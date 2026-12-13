# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""One robot: motion along its path, battery, and the state a fleet manager reads."""
import math
import numpy as np
import world

VMAX, ACC, TURN = 1.3, 0.7, 1.6
DRAIN_DRIVE, DRAIN_IDLE, CHARGE = 3.0, 0.8, 11.0  # percent per minute: about ten times a real robot's


def wrap(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


class Robot:
    def __init__(self, idx, x, y, yaw, battery, rng):
        self.id, self.x, self.y, self.yaw, self.battery, self.rng = idx, x, y, yaw, battery, rng
        self.v = self.w = 0.0
        self.path, self.arc, self.s, self.lat = None, None, 0.0, 0.0
        self.legs, self.order, self.goal_name, self.goal = [], "", "", None
        self.dwell = 0.0
        self.paused = self.operator = self.charging = False
        self.halted = False  # this robot has received the fleet stop
        self.cell_fault = False
        self.low = False
        self.fault, self.fault_t, self.fix_at, self.pallet = None, 0.0, 0.0, None
        self.recover_until = 0.0
        self.wait_on = 0  # id of the robot this one waits for
        self.run = [0.0, 0.0]  # distance and time since the last speed sample
        self.held_by, self.held_t, self.ignore, self.ignore_until = None, 0.0, None, 0.0
        self.aisle_lock = set()
        self.est = np.zeros(3)  # error of the pose estimate: x, y, yaw
        self.silent_until = 0.0
        self.note = ""
        self.plan_rev = 0
        self.state, self.since = "driving", 0.0
        self.odo = 0.0

    @property
    def name(self):
        return f"amr_{self.id}"

    def set_path(self, pts):
        self.path = pts
        self.plan_rev += 1
        self.s, self.lat = 0.0, self.lat * 0.5
        if pts is not None:
            self.arc = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
            self.aisles = [world.aisle_at(px, py) for px, py in pts]

    @property
    def left(self):
        return 0.0 if self.path is None else float(self.arc[-1] - self.s)

    def at(self, s):
        return float(np.interp(s, self.arc, self.path[:, 0])), float(np.interp(s, self.arc, self.path[:, 1]))

    def next_aisle(self):
        """(distance, name) of the next aisle on the path that this robot has no right of way in, within 6 m."""
        i = int(np.searchsorted(self.arc, self.s))
        for k in range(i, min(len(self.aisles), i + 24)):
            a = self.aisles[k]
            if a and a not in self.aisle_lock:
                return float(self.arc[k] - self.s), a
        return None

    def move(self, dt, limit):
        """Advances along the path, stopping within `limit` metres."""
        if self.path is None:
            self.v = max(0.0, self.v - 2 * ACC * dt)
            self.w = 0.0
            return
        room = max(0.0, min(limit, self.left))
        ax, ay = self.at(self.s + 0.6)
        bx, by = self.at(self.s)
        if self.left > 0.15:
            want = math.atan2(ay - by, ax - bx)
        else:
            want = self.goal[2]
        err = wrap(want - self.yaw)
        self.w = float(np.clip(err * 3, -TURN, TURN))
        self.yaw = wrap(self.yaw + self.w * dt)
        target = min(VMAX, math.sqrt(2 * ACC * room)) * max(0.0, 1 - abs(err) / 0.9)
        self.v += float(np.clip(target - self.v, -2.5 * ACC * dt, ACC * dt))
        self.v = max(0.0, min(self.v, room / dt))
        self.s += self.v * dt
        self.odo += self.v * dt
        px, py = self.at(self.s)
        self.x, self.y = px - math.sin(self.yaw) * self.lat, py + math.cos(self.yaw) * self.lat

    def power(self, dt):
        if self.charging:
            rate = CHARGE * (1.0 if self.battery < 80 else 0.5)
        else:
            rate = -(DRAIN_DRIVE if self.v > 0.1 else DRAIN_IDLE) * (3.2 if self.cell_fault else 1.0)
        self.rate = rate
        self.run[0] += self.v * dt
        self.run[1] += dt
        self.battery = min(100.0, max(0.0, self.battery + rate * dt / 60))

    def estimate(self):
        j = self.rng.normal(0, (0.006, 0.006, 0.002))
        return self.x + self.est[0] + j[0], self.y + self.est[1] + j[1], wrap(self.yaw + self.est[2] + j[2])
