# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""ROS 2 node of the simulated workcell. Parameters: `speed` (0.1 to 1.0), `seed`, `history` (cycles made at start).

A protective stop holds until `/workcell/reset` is called."""

import math
import signal
import time

import rclpy
from builtin_interfaces.msg import Time
from diagnostic_msgs.msg import DiagnosticArray, DiagnosticStatus, KeyValue
from example_interfaces.srv import SetBool, Trigger
from geometry_msgs.msg import PoseStamped, WrenchStamped
from rcl_interfaces.msg import FloatingPointRange, ParameterDescriptor, SetParametersResult
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile
from sensor_msgs.msg import JointState, PointCloud2, PointField

import cell as model

BASE = "panda_link0"
KEPT = 24
KEPT_RECORDINGS = 32  # more, because a stopped cycle is recorded twice: at the stop and at its end
# Spread so that every slot of the pallet also has a good cycle.
HISTORY_EVENTS = {13: "offset", 17: "misalignment", 20: "regrip", 22: "slip"}
LEVEL = {"ok": DiagnosticStatus.OK, "retry": DiagnosticStatus.WARN, "failed": DiagnosticStatus.ERROR}


def stamp(seconds):
    whole = math.floor(seconds)
    return Time(sec=int(whole), nanosec=int((seconds - whole) * 1e9))


def pairs(values):
    return [KeyValue(key=k, value=str(v)) for k, v in values.items()]


class Workcell(Node):
    def __init__(self):
        super().__init__("workcell")
        self.declare_parameter("seed", 7)
        self.declare_parameter("history", 24)
        limits = ParameterDescriptor(
            description="Speed override", floating_point_range=[FloatingPointRange(from_value=0.1, to_value=1.0)]
        )
        self.declare_parameter("speed", 1.0, limits)
        self.add_on_set_parameters_callback(self.on_parameters)

        latched = QoSProfile(depth=KEPT, durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.joints = self.create_publisher(JointState, "/joint_states", 10)
        self.wrench = self.create_publisher(WrenchStamped, "/tool/wrench", 10)
        self.tool = self.create_publisher(PoseStamped, "/tool/pose", 10)
        self.part = self.create_publisher(PoseStamped, "/workcell/part", 10)
        self.status = self.create_publisher(DiagnosticArray, "/workcell/status", 10)
        self.cycles = self.create_publisher(DiagnosticArray, "/workcell/cycles", latched)
        self.recordings = self.create_publisher(PointCloud2, "/workcell/recordings", QoSProfile(depth=KEPT_RECORDINGS, durability=DurabilityPolicy.TRANSIENT_LOCAL))
        self.create_service(SetBool, "/workcell/run", self.on_run)
        self.create_service(Trigger, "/workcell/inject_misalignment", lambda q, r: self.on_inject("misalignment", r))
        self.create_service(Trigger, "/workcell/inject_slip", lambda q, r: self.on_inject("slip", r))
        self.create_service(Trigger, "/workcell/reset", self.on_reset)

        self.cell = model.Cell(self.get_parameter("seed").value)
        began = time.time()
        made = model.make_history(self.cell, HISTORY_EVENTS, self.get_parameter("history").value) if self.get_parameter("history").value else []
        self.cell.speed = self.get_parameter("speed").value
        self.offset = time.time() - self.cell.time
        for report in made:
            self.publish_report(report)
        self.get_logger().info(f"made {len(made)} cycles of history in {time.time() - began:.1f} s")
        self.ticks = 0
        self.last_status = None
        self.create_timer(model.DT, self.on_tick)

    # ---- commands ----

    def on_parameters(self, parameters):
        for p in parameters:
            if p.name == "speed" and hasattr(self, "cell"):
                self.cell.speed = float(p.value)
        return SetParametersResult(successful=True)

    def on_run(self, request, response):
        if request.data and self.cell.phase == model.STOPPED:
            response.success, response.message = False, "In protective stop: reset first"
            return response
        self.cell.running = request.data
        response.success, response.message = True, "Running" if request.data else "Paused"
        return response

    def on_inject(self, kind, response):
        if self.cell.armed:
            response.success, response.message = False, f"A {self.cell.armed} is already armed"
            return response
        self.cell.armed = kind
        before = {"misalignment": model.INSERT, "slip": model.LIFT}[kind]
        when = "this" if self.cell.phase < before else "the next"
        response.success, response.message = True, f"{kind.capitalize()} armed for {when} cycle"
        return response

    def on_reset(self, _request, response):
        if self.cell.phase != model.STOPPED:
            response.success, response.message = False, "Not in protective stop"
            return response
        self.cell.reset_asked = self.cell.running = True
        response.success, response.message = True, "Reset: backing out and rejecting the part"
        return response

    # ---- publishing ----

    def on_tick(self):
        c = self.cell
        # Catch up with the clock, but never by more than a few ticks at once.
        due = time.time() - self.offset
        if due - c.time > 0.5:
            self.offset = time.time() - c.time - model.DT
            due = c.time + model.DT
        while c.time + model.DT <= due + 1e-6:
            c.step()
            for report in c.finished:
                self.publish_report(report)
            c.finished = []
            if c.stopped:
                # So that a page opened during the stop can show how it came about.
                self.publish_recording(c.stopped)
                c.stopped = None
            self.publish_tick()

    def publish_tick(self):
        c = self.cell
        now = stamp(c.time + self.offset)
        self.publish_status(now)
        w = WrenchStamped()
        w.header.stamp, w.header.frame_id = now, BASE
        w.wrench.force.x, w.wrench.force.y, w.wrench.force.z = map(float, c.force)
        self.wrench.publish(w)
        self.tool.publish(self.pose(now, c.tool, (1.0, 0.0, 0.0, 0.0)))
        half = c.tilt / 2
        self.part.publish(self.pose(now, c.part, (0.0, math.sin(half), 0.0, math.cos(half))))
        # Last, so that a subscriber has the rest of the sample when the joint state arrives.
        j = JointState()
        j.header.stamp, j.header.frame_id = now, BASE
        j.name = [f"panda_joint{i}" for i in range(1, 8)] + ["panda_finger_joint1", "panda_finger_joint2"]
        j.position = [*map(float, c.q), float(c.finger), float(c.finger)]
        j.velocity = [*map(float, c.qd), 0.0, 0.0]
        j.effort = [*map(float, c.tau), 0.0, 0.0]
        self.joints.publish(j)

    def pose(self, now, p, q):
        m = PoseStamped()
        m.header.stamp, m.header.frame_id = now, BASE
        m.pose.position.x, m.pose.position.y, m.pose.position.z = map(float, p)
        m.pose.orientation.x, m.pose.orientation.y, m.pose.orientation.z, m.pose.orientation.w = q
        return m

    def publish_status(self, now):
        c = self.cell
        phase = c.shown_phase()
        state = "stopped" if phase == model.STOPPED else "running" if c.running else "paused"
        key = (c.cycle, phase, state, c.attempt, c.armed, c.speed)
        self.ticks += 1
        if key == self.last_status and self.ticks % 5:
            return
        self.last_status = key
        s = DiagnosticStatus(name="workcell", hardware_id="simulated")
        s.level = DiagnosticStatus.ERROR if state == "stopped" else DiagnosticStatus.OK
        s.message = c.reason if state == "stopped" else state
        s.values = pairs(
            {
                "state": state, "cycle": c.cycle, "phase": phase, "cycle_start": f"{c.cycle_start + self.offset:.6f}",
                "speed": f"{c.speed:.2f}", "rate": f"{c.rate:.3f}", "attempt": c.attempt, "armed": c.armed,
                "slot": (c.cycle - 1) % 6, "pallet": "".join(c.pallet),
            }
        )
        m = DiagnosticArray(status=[s])
        m.header.stamp = now
        self.status.publish(m)

    def publish_report(self, report):
        begun = stamp(report["start"] + self.offset)
        s = DiagnosticStatus(name=f"cycle {report['id']}", message=report["reason"], hardware_id="simulated", level=LEVEL[report["outcome"]])
        s.values = pairs(
            {
                "cycle": report["id"], "start": f"{report['start'] + self.offset:.6f}", "end": f"{report['end'] + self.offset:.6f}",
                "outcome": report["outcome"], "attempts": report["attempts"], "slot": report["slot"], "pallet": report["pallet"],
            }
        )
        m = DiagnosticArray(status=[s])
        m.header.stamp = begun
        self.publish_recording(report)
        self.cycles.publish(m)

    def publish_recording(self, report):
        begun = stamp(report["start"] + self.offset)
        rows = report["rows"]
        table = PointCloud2(height=1, width=rows.shape[0], point_step=4 * rows.shape[1], row_step=4 * rows.size, is_dense=True)
        table.header.stamp, table.header.frame_id = begun, BASE
        table.fields = [PointField(name=n, offset=4 * i, datatype=PointField.FLOAT32, count=1) for i, n in enumerate(model.COLUMNS)]
        table.data = rows.tobytes()
        self.recordings.publish(table)


def main():
    rclpy.init()
    node = Workcell()

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    node.destroy_node()
    rclpy.try_shutdown()


if __name__ == "__main__":
    main()
