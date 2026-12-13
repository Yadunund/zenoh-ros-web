# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""A simulated delivery robot: ten real rclpy nodes whose compute time is simulated and whose messages, clocks and losses are real.

Every stage copies `header.stamp` from its input, holds a one-deep input queue and keeps the newest message, as perception nodes do.
"""
import array
import math
import random
import sys
import threading
import time

import numpy as np
import rclpy
from builtin_interfaces.msg import Time
from example_interfaces.srv import SetBool
from geometry_msgs.msg import Point32, PolygonStamped, PoseStamped, TwistStamped
from nav_msgs.msg import Odometry, Path
from rcl_interfaces.msg import FloatingPointRange, ParameterDescriptor, SetParametersResult
from rclpy.executors import SingleThreadedExecutor
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile
from sensor_msgs.msg import CameraInfo, Image, JointState, PointCloud2, PointField
from std_msgs.msg import Bool

import scene

SEED = int(sys.argv[1]) if len(sys.argv) > 1 else 7
WORLD = scene.World()


def stamp(t):
    return Time(sec=int(t), nanosec=int((t % 1) * 1e9))


def seconds(s):
    return s.sec + s.nanosec * 1e-9


class Base(Node):
    """A node with ranged floating-point parameters, readable and settable from outside."""

    def __init__(self, name, params=None):
        super().__init__(name)
        self.p = {}
        self.rng = random.Random(f"{SEED}/{name}")
        for key, (value, lo, hi, text) in (params or {}).items():
            d = ParameterDescriptor(description=text, floating_point_range=[FloatingPointRange(from_value=float(lo), to_value=float(hi))])
            self.p[key] = self.declare_parameter(key, float(value), d).value
        self.add_on_set_parameters_callback(self._on_set)

    def _on_set(self, params):
        for q in params:
            if q.name in self.p:
                self.p[q.name] = float(q.value)
        return SetParametersResult(successful=True)

    def spread(self, mean_ms, frac=0.12, tail=0.04):
        """A service time in seconds: log-normal around the mean, with an occasional long one."""
        v = mean_ms * math.exp(self.rng.gauss(0, frac))
        return (v * self.rng.uniform(1.6, 2.4) if self.rng.random() < tail else v) / 1000


class Stage(Base):
    """Takes the newest input, is busy for its compute time, then publishes the result."""

    def __init__(self, name, params=None):
        super().__init__(name, params)
        self.slot = None
        self.alive = True
        self.cond = threading.Condition()
        self.worker = threading.Thread(target=self._work, daemon=True)
        self.worker.start()

    def take(self, job):
        with self.cond:
            self.slot = job
            self.cond.notify()

    def _work(self):
        while True:
            with self.cond:
                while self.slot is None and self.alive:
                    self.cond.wait()
                if not self.alive:
                    return
                job, self.slot = self.slot, None
            started = time.monotonic()
            busy = self.busy()
            publish = self.process(job)
            time.sleep(max(0.0, busy - (time.monotonic() - started)))
            if self.alive and rclpy.ok():
                try:
                    publish()
                except Exception:  # the node can be destroyed between the check and the publish
                    return

    def stop(self):
        with self.cond:
            self.alive = False
            self.cond.notify()


class CameraDriver(Stage):
    def __init__(self):
        super().__init__("camera_driver", {
            "readout_ms": (34, 2, 120, "Exposure to publication"),
            "lost_frames": (0.0, 0, 0.8, "Share of frames the driver drops"),
        })
        self.camera = scene.Camera(np.random.default_rng(SEED))
        self.pub = self.create_publisher(Image, "/camera/image_raw", 5)
        self.info = self.create_publisher(CameraInfo, "/camera/camera_info", 5)
        self.create_timer(0.1, self.shutter)

    def shutter(self):
        if self.rng.random() >= self.p["lost_frames"]:
            self.take(time.time())

    def busy(self):
        return self.spread(self.p["readout_ms"], 0.06)

    def process(self, t):
        pixels = self.camera.render(t, WORLD.travel)
        m = Image(height=scene.H, width=scene.W, encoding="rgb8", step=scene.W * 3)
        m.header.stamp, m.header.frame_id = stamp(t), "camera_optical"
        m.data = array.array("B", pixels.tobytes())
        i = CameraInfo(header=m.header, height=scene.H, width=scene.W, k=[scene.F, 0.0, scene.CX, 0.0, scene.F, scene.CY, 0.0, 0.0, 1.0])
        return lambda: (self.pub.publish(m), self.info.publish(i))


class Rectifier(Stage):
    def __init__(self):
        super().__init__("rectifier", {"compute_ms": (6, 1, 80, "Compute time per frame")})
        self.pub = self.create_publisher(Image, "/camera/image_rect", 5)
        self.create_subscription(Image, "/camera/image_raw", self.take, 5)

    def busy(self):
        return self.spread(self.p["compute_ms"])

    def process(self, m):
        return lambda: self.pub.publish(m)


def person_box(t, rng, sigma):
    x, z, _ = WORLD.person(t)
    x, z = x + rng.gauss(0, sigma), z + rng.gauss(0, sigma * 2)
    top, foot, half = scene.CAM_HEIGHT - scene.PERSON_HEIGHT - 0.08, scene.CAM_HEIGHT + 0.04, 0.42
    return [Point32(x=x + a * half, y=b, z=z) for a, b in ((-1, top), (1, top), (1, foot), (-1, foot))]


class Detector(Stage):
    """Stands in for a learned person detector (camera) or a clusterer (lidar): the true person at the frame's stamp, plus noise."""

    def __init__(self, name, msg, source, target, compute_ms, sigma):
        super().__init__(name, {
            "compute_ms": (compute_ms, 5, 200, "Compute time per frame"),
            "contention_ms": (0, 0, 400, "Extra time lost to other load on the machine"),
        })
        self.sigma = sigma
        self.pub = self.create_publisher(PolygonStamped, target, 5)
        self.create_subscription(msg, source, lambda m: self.take(m.header), 5)

    def busy(self):
        return self.spread(self.p["compute_ms"], 0.09) + self.spread(self.p["contention_ms"], 0.2)

    def process(self, header):
        out = PolygonStamped(header=header)
        out.polygon.points = person_box(seconds(header.stamp), self.rng, self.sigma)
        return lambda: self.pub.publish(out)


class LidarDriver(Stage):
    def __init__(self):
        super().__init__("lidar_driver", {"packet_ms": (9, 2, 80, "End of sweep to publication")})
        self.lidar = scene.Lidar(np.random.default_rng(SEED + 1))
        self.pub = self.create_publisher(PointCloud2, "/lidar/points", 5)
        self.fields = [PointField(name=n, offset=4 * i, datatype=PointField.FLOAT32, count=1) for i, n in enumerate(("x", "y", "z", "intensity"))]
        self.first = self.create_timer(0.05, self.begin)

    def begin(self):
        # Half a period after the camera, so the two sensors reach the tracker in turn.
        self.destroy_timer(self.first)
        self.create_timer(0.1, lambda: self.take(time.time()))

    def busy(self):
        return self.spread(self.p["packet_ms"], 0.06)

    def process(self, t):
        pts = self.lidar.scan(t)
        m = PointCloud2(height=1, width=len(pts), fields=self.fields, point_step=16, row_step=16 * len(pts), is_dense=True)
        m.header.stamp, m.header.frame_id = stamp(t), "camera_optical"
        m.data = array.array("B", pts.tobytes())
        return lambda: self.pub.publish(m)


class Tracker(Stage):
    """Fuses both detectors: one output per input, carrying that input's stamp."""

    def __init__(self):
        super().__init__("tracker", {"compute_ms": (9, 1, 120, "Compute time per update")})
        self.pub = self.create_publisher(PolygonStamped, "/tracks", 5)
        for topic in ("/detections", "/lidar/obstacles"):
            self.create_subscription(PolygonStamped, topic, self.take, 5)

    def busy(self):
        return self.spread(self.p["compute_ms"], 0.2)

    def process(self, m):
        return lambda: self.pub.publish(m)


class Planner(Stage):
    def __init__(self):
        super().__init__("planner", {
            "compute_ms": (26, 5, 250, "Compute time per plan"),
            "horizon_m": (3.0, 1, 6, "Length of the plan"),
        })
        self.pub = self.create_publisher(Path, "/plan", 5)
        self.create_subscription(PolygonStamped, "/tracks", self.take, 5)

    def busy(self):
        return self.spread(self.p["compute_ms"], 0.15)

    def process(self, m):
        px = sum(p.x for p in m.polygon.points) / 4
        z = m.polygon.points[0].z
        path = Path(header=m.header)
        dodge = -math.copysign(0.45, px) * max(0.0, 1 - abs(px) / 1.2)
        n = 24
        for i in range(n):
            s = self.p["horizon_m"] * i / (n - 1)
            q = PoseStamped(header=m.header)
            q.pose.position.z, q.pose.position.x = s, dodge * math.exp(-((s - z) ** 2))
            path.poses.append(q)
        return lambda: self.pub.publish(path)


class Controller(Base):
    """Runs at a fixed rate on the newest plan, and stops when that plan is too old."""

    def __init__(self):
        super().__init__("controller", {
            "max_speed": (1.0, 0, 1.6, "Top speed (m/s)"),
            "max_plan_age": (1.0, 0.2, 5, "Stop when the plan is older than this (s)"),
        })
        self.plan = None
        self.pub = self.create_publisher(TwistStamped, "/cmd_vel", 5)
        self.create_subscription(Path, "/plan", self.on_plan, 5)
        self.create_timer(1 / 50, self.tick)

    def on_plan(self, m):
        if self.plan is None or seconds(m.header.stamp) >= seconds(self.plan.header.stamp) - 1.0:
            self.plan = m

    def tick(self):
        if self.plan is None:
            return
        out = TwistStamped(header=self.plan.header)
        fresh = time.time() - seconds(self.plan.header.stamp) < self.p["max_plan_age"]
        bend = max(abs(q.pose.position.x) for q in self.plan.poses)
        out.twist.linear.x = self.p["max_speed"] * (1 - 0.25 * bend) if fresh else 0.0
        self.pub.publish(out)


class Drive(Base):
    """Motor controller: follows the commanded speed within its acceleration, or holds."""

    def __init__(self):
        super().__init__("base", {"braking": (1.1, 0.3, 2.5, "Braking (m/s2)"), "acceleration": (0.8, 0.2, 2, "Acceleration (m/s2)")})
        self.target = 0.0
        self.held = False
        self.last = time.monotonic()
        self.pub = self.create_publisher(JointState, "/wheel_commands", 5)
        self.odom = self.create_publisher(Odometry, "/odom", 5)
        self.create_subscription(TwistStamped, "/cmd_vel", self.on_cmd, 5)
        self.create_service(SetBool, "/base/hold", self.on_hold)
        latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.said = self.create_publisher(Bool, "/base/held", latched)
        self.said.publish(Bool(data=False))
        self.create_timer(0.04, self.tick)

    def on_hold(self, req, res):
        self.held = req.data
        self.said.publish(Bool(data=self.held))
        res.success, res.message = True, "holding" if req.data else "released"
        return res

    def on_cmd(self, m):
        self.target = m.twist.linear.x
        w = (0.0 if self.held else self.target) / 0.085
        self.pub.publish(JointState(header=m.header, name=["left_wheel", "right_wheel"], velocity=[w, w]))

    def tick(self):
        now = time.monotonic()
        dt, self.last = now - self.last, now
        goal = 0.0 if self.held else self.target
        step = goal - WORLD.speed
        step = max(-self.p["braking"] * dt, min(self.p["acceleration"] * dt, step))
        WORLD.speed = max(0.0, WORLD.speed + step)
        WORLD.travel += WORLD.speed * dt
        o = Odometry(child_frame_id="base_link")
        o.header.stamp, o.header.frame_id = stamp(time.time()), "odom"
        o.pose.pose.position.x = WORLD.travel
        o.twist.twist.linear.x = WORLD.speed + self.rng.gauss(0, 0.004)
        self.odom.publish(o)


class Scenario(Node):
    """Destroys and recreates the tracker node on request, so the page sees a node really leave the graph."""

    def __init__(self, executor):
        super().__init__("scenario")
        self.executor_ = executor
        self.tracker = None
        self.want = True
        self.create_service(SetBool, "/scenario/tracker_down", self.on_call)
        self.create_timer(0.1, self.tick)

    def on_call(self, req, res):
        self.want = not req.data
        res.success, res.message = True, "tracker " + ("down" if req.data else "up")
        return res

    def tick(self):
        if self.want and self.tracker is None:
            self.tracker = Tracker()
            self.executor_.add_node(self.tracker)
        elif not self.want and self.tracker is not None:
            self.tracker.stop()
            self.executor_.remove_node(self.tracker)
            self.tracker.destroy_node()
            self.tracker = None


def main():
    rclpy.init()
    ex = SingleThreadedExecutor()
    nodes = [
        CameraDriver(), Rectifier(), Detector("detector", Image, "/camera/image_rect", "/detections", 72, 0.025),
        LidarDriver(), Detector("clusterer", PointCloud2, "/lidar/points", "/lidar/obstacles", 24, 0.015),
        Planner(), Controller(), Drive(), Scenario(ex),
    ]
    for n in nodes:
        ex.add_node(n)
    try:
        ex.spin()
    except (KeyboardInterrupt, rclpy.executors.ExternalShutdownException):
        pass


if __name__ == "__main__":
    main()
