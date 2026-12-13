# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""Publishes the simulated fleet on ROS 2 and takes the operator's commands. Run by run.sh."""
import math
import os
import time
import numpy as np
import rclpy
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from diagnostic_msgs.msg import DiagnosticArray, DiagnosticStatus, KeyValue
from example_interfaces.srv import SetBool, Trigger
from geometry_msgs.msg import PoseStamped, PoseWithCovarianceStamped, TransformStamped
from nav_msgs.msg import OccupancyGrid, Odometry, Path
from sensor_msgs.msg import BatteryState, LaserScan
from std_msgs.msg import String
from tf2_msgs.msg import TFMessage
from visualization_msgs.msg import Marker, MarkerArray
import world
from fleet import Fleet

RATE = 20
WARMUP_S = 600.0
LATCHED = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL, reliability=ReliabilityPolicy.RELIABLE)
SENSOR = QoSProfile(depth=5, reliability=ReliabilityPolicy.BEST_EFFORT)


def yaw_of(q):
    return math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))


def turn(q, yaw):
    q.z, q.w = math.sin(yaw / 2), math.cos(yaw / 2)


class Sim(Node):
    def __init__(self):
        super().__init__("fleet_sim")
        now = time.time()
        self.fleet = Fleet(int(os.environ.get("FLEET_SEED", "58")), now - WARMUP_S)
        while self.fleet.t < now:
            if abs(self.fleet.t - (now - 45)) < 0.05:
                self.fleet.next_rush = self.fleet.t  # the page opens on a busy spell
            self.fleet.step(0.1)
        self.fleet.logs.clear()
        self.fleet.changed = True
        self.rng = np.random.default_rng(1)
        self.tick = 0
        self.tf = self.create_publisher(TFMessage, "/tf", 100)
        self.diag = self.create_publisher(DiagnosticArray, "/diagnostics", 10)
        self.history = self.create_publisher(DiagnosticArray, "/fleet/history", LATCHED)
        self.map = self.create_publisher(OccupancyGrid, "/map", LATCHED)
        self.layout = self.create_publisher(MarkerArray, "/warehouse/layout", LATCHED)
        self.obstacles = self.create_publisher(MarkerArray, "/fleet/obstacles", LATCHED)
        self.create_service(SetBool, "/fleet/stop", self.on_stop)
        self.pubs, self.revs, self.seen_pallets, self.history_at = {}, {}, None, 0.0
        for r in self.fleet.robots:
            n = r.name
            self.pubs[r.id] = (
                self.create_publisher(Odometry, f"/{n}/odom", 10),
                self.create_publisher(BatteryState, f"/{n}/battery_state", 10),
                self.create_publisher(Path, f"/{n}/plan", LATCHED),
                self.create_publisher(PoseWithCovarianceStamped, f"/{n}/amcl_pose", LATCHED),
                self.create_publisher(LaserScan, f"/{n}/scan", SENSOR),
            )
            self.create_subscription(PoseStamped, f"/{n}/goal_pose", lambda m, r=r: self.on_goal(r, m), 10)
            self.create_subscription(PoseWithCovarianceStamped, f"/{n}/initialpose", lambda m, r=r: self.on_pose(r, m), 10)
            self.create_service(SetBool, f"/{n}/pause", lambda q, a, r=r: self.answer(a, r, lambda: self.fleet.pause(r, q.data)))
            self.create_service(Trigger, f"/{n}/charge", lambda q, a, r=r: self.answer(a, r, lambda: self.fleet.charge(r)))
            self.create_service(Trigger, f"/{n}/recover", lambda q, a, r=r: self.answer(a, r, lambda: self.fleet.recover(r)))
        # For demonstrations and checks: "silent 5 25", "lost 3", "low 2", "blocked", "wave B2 B3".
        self.create_subscription(String, "/sim/cause", lambda m: self.cause(*m.data.split()), 10)
        self.publish_warehouse()
        self.create_timer(1 / RATE, self.step)

    def cause(self, what, *args):
        f = self.fleet
        robot = [r for r in f.robots if args and args[0] == str(r.id)]
        if what == "silent":
            robot[0].silent_until = f.t + float(args[1])
        elif what == "wave":
            f.start_wave(args)
        elif what == "low":
            robot[0].cell_fault, robot[0].battery = True, min(robot[0].battery, 20.0)
        else:
            getattr(f, {"lost": "cause_localisation", "blocked": "cause_blocked"}[what])(robot or f.robots)

    def answer(self, res, robot, act):
        # A robot whose radio is down does not execute commands; a service has to answer, so it says so.
        res.success, res.message = (False, "No radio link to the robot") if robot.silent_until else act()
        return res

    def on_stop(self, req, res):
        res.success, res.message = self.fleet.stop(req.data)
        return res

    def on_goal(self, r, m):
        if not r.silent_until:
            self.fleet.goal(r, m.pose.position.x, m.pose.position.y, yaw_of(m.pose.orientation))

    def on_pose(self, r, m):
        if not r.silent_until:
            p = m.pose.pose
            self.fleet.initial_pose(r, p.position.x, p.position.y, yaw_of(p.orientation))

    def stamp(self):
        return self.get_clock().now().to_msg()

    def publish_warehouse(self):
        g = OccupancyGrid()
        g.header.frame_id, g.header.stamp = "map", self.stamp()
        g.info.resolution, g.info.height, g.info.width = world.RES, *world.GRID.shape
        g.info.origin.orientation.w = 1.0
        g.data = world.GRID.ravel().tolist()
        self.map.publish(g)
        out = MarkerArray()

        def add(ns, text, x, y, z, sx, sy, sz, yaw=0.0):
            m = Marker()
            m.header.frame_id, m.ns, m.id, m.type = "map", ns, len(out.markers), Marker.CUBE
            m.text = text
            m.pose.position.x, m.pose.position.y, m.pose.position.z = float(x), float(y), float(z)
            turn(m.pose.orientation, yaw)
            m.scale.x, m.scale.y, m.scale.z = float(sx), float(sy), float(sz)
            m.color.r = m.color.g = m.color.b = 0.6
            m.color.a = 1.0
            out.markers.append(m)

        for x0, y0, x1, y1 in world.RACKS:
            n = 4
            w = (x1 - x0) / n
            for k in range(n):
                add("rack", "", x0 + w * (k + 0.5), (y0 + y1) / 2, 0.6, w - 0.08, y1 - y0, 1.2)
        for group, ns in ((world.CHARGERS, "charger"), (world.DOCKS, "dock"), (world.PICKS, "pick")):
            for name, (x, y, yaw) in group.items():
                add(ns, name, x, y, 0.01, 1.5, 1.2, 0.02, yaw)
        for name, (x0, x1, cy, d) in world.AISLES.items():
            add("aisle", name, (x0 + x1) / 2, cy, 0.01, x1 - x0, 2.0, 0.01, 0.0 if d > 0 else math.pi)
        self.layout.publish(out)

    def publish_obstacles(self):
        out = MarkerArray()
        out.markers.append(Marker(action=Marker.DELETEALL))
        # Only what a robot has reported: the fleet does not know of a pallet before a robot meets it.
        for k, p in enumerate(r.pallet for r in self.fleet.robots if r.pallet):
            m = Marker()
            m.header.frame_id, m.ns, m.id, m.type, m.text = "map", "pallet", k, Marker.CUBE, p[2]
            m.pose.position.x, m.pose.position.y, m.pose.position.z = p[0], p[1], 0.4
            m.pose.orientation.w = 1.0
            m.scale.x, m.scale.y, m.scale.z = world.PALLET[0], world.PALLET[1], 0.8
            m.color.r, m.color.g, m.color.b, m.color.a = 0.9, 0.2, 0.2, 1.0
            out.markers.append(m)
        self.obstacles.publish(out)

    def step(self):
        f = self.fleet
        f.step(1 / RATE)
        f.t = max(f.t, time.time() - 0.2)
        k, self.tick = self.tick, self.tick + 1
        now = self.stamp()
        live = [r for r in f.robots if not r.silent_until]
        self.publish_tf(live, now, k % 2 == 0)
        for r in live:
            self.publish_robot(r, now, k + r.id * 3)
        if k % 10 == 0:
            self.publish_diagnostics(live, now)
        if f.changed and f.t - self.history_at > 0.5:
            f.changed, self.history_at = False, f.t
            self.publish_history(now)
        pallets = [id(r.pallet) for r in f.robots if r.pallet]
        if pallets != self.seen_pallets:
            self.seen_pallets = pallets
            self.publish_obstacles()
        while f.logs:
            level, name, text = f.logs.popleft()
            getattr(self.get_logger().get_child(name), {"warn": "warning"}.get(level, level))(text)

    def publish_tf(self, live, now, correct):
        """odom -> base_link is the robot's smooth odometry; map -> odom carries the localisation correction."""
        msg = TFMessage()
        for r in live:
            x, y, yaw = r.estimate()
            if correct:
                msg.transforms.append(self.frame("map", f"{r.name}/odom", r.est[0], r.est[1], 0.0, now))
            msg.transforms.append(self.frame(f"{r.name}/odom", f"{r.name}/base_link", x - r.est[0], y - r.est[1], yaw, now))
        self.tf.publish(msg)

    def frame(self, parent, child, x, y, yaw, now):
        t = TransformStamped()
        t.header.frame_id, t.header.stamp, t.child_frame_id = parent, now, child
        t.transform.translation.x, t.transform.translation.y = float(x), float(y)
        turn(t.transform.rotation, yaw)
        return t

    def publish_robot(self, r, now, k):
        odom, battery, plan, amcl, scan = self.pubs[r.id]
        if k % 2 == 0:
            m = Odometry()
            m.header.frame_id, m.header.stamp, m.child_frame_id = f"{r.name}/odom", now, f"{r.name}/base_link"
            m.pose.pose.position.x, m.pose.pose.position.y = r.x, r.y
            turn(m.pose.pose.orientation, r.yaw)
            m.twist.twist.linear.x = float(r.v + (self.rng.normal(0, 0.012) if r.v > 0.01 else 0))
            m.twist.twist.angular.z = float(r.w)
            odom.publish(m)
        if k % RATE == 0:
            b = BatteryState()
            b.header.stamp, b.header.frame_id, b.present = now, f"{r.name}/base_link", True
            b.percentage = r.battery / 100
            b.voltage = 46.0 + 8.0 * r.battery / 100 + float(self.rng.normal(0, 0.03))
            b.current = 22.0 if r.charging else -(3.0 + 9.0 * r.v)
            b.power_supply_status = 1 if r.charging else 2
            battery.publish(b)
        if k % 10 == 0:
            p = PoseWithCovarianceStamped()
            p.header.frame_id, p.header.stamp = "map", now
            x, y, yaw = r.estimate()
            p.pose.pose.position.x, p.pose.pose.position.y = x, y
            turn(p.pose.pose.orientation, yaw)
            sd = 0.75 if r.fault == "localisation" else 0.05
            p.pose.covariance[0] = p.pose.covariance[7] = sd * sd
            p.pose.covariance[35] = (0.35 if sd > 0.5 else 0.02) ** 2
            amcl.publish(p)
        rev = (r.plan_rev, r.path is None)
        if self.revs.get(r.id) != rev or k % (2 * RATE) == 0:
            self.revs[r.id] = rev
            m = Path()
            m.header.frame_id, m.header.stamp = "map", now
            if r.path is not None and r.left > 0.2:
                i = int(np.searchsorted(r.arc, r.s))
                for x, y in r.path[i::2].tolist() + [r.path[-1].tolist()]:
                    q = PoseStamped()
                    q.header.frame_id = "map"
                    q.pose.position.x, q.pose.position.y, q.pose.orientation.w = x, y, 1.0
                    m.poses.append(q)
            plan.publish(m)
        if k % 3 == 0 and scan.get_subscription_count() > 0:
            f = self.fleet
            m = LaserScan()
            m.header.frame_id, m.header.stamp = f"{r.name}/base_link", now
            m.angle_min, m.angle_increment = -math.pi, 2 * math.pi / 360
            m.angle_max = math.pi - m.angle_increment
            m.range_min, m.range_max, m.scan_time = 0.4, 12.0, 3 / RATE
            m.ranges = world.scan((r.x, r.y, r.yaw), [(q.x, q.y) for q in f.robots if q is not r], [p[:2] for p in f.pallets], self.rng).tolist()
            scan.publish(m)

    def publish_diagnostics(self, live, now):
        msg = DiagnosticArray()
        msg.header.stamp = now
        for r in live:
            values = {
                "state": r.state,
                "since": f"{r.since:.1f}",
                "alert_since": f"{r.fault_t if r.level and r.battery > 0 else r.since:.1f}",
                "action": r.action,
                "waiting_for": r.held_by or "" if r.state == "waiting" else "",
                "waiting_on": f"amr_{r.wait_on}" if r.state == "waiting" and r.wait_on else "",
                "order": r.order,
                "goal": r.goal_name,
                "goal_xy": f"{r.goal[0]:.2f} {r.goal[1]:.2f}" if r.goal and r.path is not None else "",
                "distance_left": f"{r.left:.1f}" if r.path is not None else "",
                "then": r.legs[1][0] if len(r.legs) > 1 else "",
                "drain_per_min": f"{r.avg:.2f}",
                "operator_goal": str(r.operator).lower(),
                "stop_received": str(r.halted).lower(),
            }
            s = DiagnosticStatus(name=f"{r.name}: fleet", hardware_id=r.name, message=r.message, level=bytes([r.level]))
            s.values = [KeyValue(key=k, value=v) for k, v in values.items()]
            msg.status.append(s)
        order = DiagnosticStatus(name="fleet: stop", hardware_id="fleet", message="Fleet stop ordered" if self.fleet.stopped else "")
        order.values = [KeyValue(key="ordered", value=str(self.fleet.stopped).lower())]
        msg.status.append(order)
        self.diag.publish(msg)

    def publish_history(self, now):
        msg = DiagnosticArray()
        msg.header.stamp = now
        for r in self.fleet.robots:
            f = self.fleet
            states = ((t, f"{state}:{place}" if place else state) for t, state, place in f.states[r.id])
            for what, rows in (("state", states), ("battery", ((t, f"{v:.1f}") for t, v in f.levels[r.id])), ("speed", ((t, f"{v:.2f}") for t, v in f.speeds[r.id]))):
                s = DiagnosticStatus(name=f"{r.name}: {what}", hardware_id=r.name)
                s.values = [KeyValue(key=f"{t:.1f}", value=v) for t, v in rows]
                msg.status.append(s)
        self.history.publish(msg)


def main():
    rclpy.init()
    node = Sim()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, rclpy.executors.ExternalShutdownException):
        pass
    finally:
        rclpy.try_shutdown()


main()
