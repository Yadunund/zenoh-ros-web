# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""The fleet: orders, aisle right of way, faults, operator commands and the recorded history. No ROS here."""
import math
from collections import deque
import numpy as np
import world
from robot import Robot, wrap

AUTO_CHARGE, RESERVE = 30.0, 15.0
KEEP_S = 660.0
SPEED_S = 5.0


class Fleet:
    def __init__(self, seed, t0):
        self.rng = np.random.default_rng(seed)
        self.t = t0
        starts = [(3.5, 18), (7, 10), (14, 2.5), (25, 13), (41, 9), (44.5, 15), (33, 22.5), (14, 22.5)]
        levels = [78, 41, 64, 93, 52, 35, 86, 59]
        self.robots = [Robot(i + 1, x, y, 0.0, b, self.rng) for i, ((x, y), b) in enumerate(zip(starts, levels))]
        self.locks = {}
        self.pallets = []  # [x, y, aisle, remove_at]
        self.stopped = False
        self.logs = deque()
        self.states = {r.id: deque([(t0, "driving", "")]) for r in self.robots}
        self.levels = {r.id: deque() for r in self.robots}
        self.speeds = {r.id: deque() for r in self.robots}
        self.changed, self.next_level, self.next_speed = True, t0, t0 + SPEED_S
        self.rush, self.rush_until, self.next_rush = (), 0.0, t0 + 120
        self.next_fault, self.kind = t0 + 60, 0
        self.orders = 4100
        for r in self.robots:
            r.avg, r.since = 2.0, t0

    def log(self, level, robot, text):
        self.logs.append((level, robot.name if robot else "fleet", text))

    # Orders ------------------------------------------------------------------

    def taken(self, me):
        return {q.goal_name for q in self.robots if q is not me} | {q.legs[0][0] for q in self.robots if q is not me and q.legs}

    def shut(self):
        return {p[2] for p in self.pallets}

    def route(self, r, goal, any_way=False):
        known = [p[:2] for p in self.pallets if r.pallet is None or p is r.pallet]
        busy = set(self.locks) - r.aisle_lock
        return world.plan((r.x, r.y), goal[:2], known, busy, any_way)

    def send(self, r, name, goal, any_way=False):
        path = self.route(r, goal, any_way)
        if path is None:
            return False
        r.goal_name, r.goal, r.charging, r.dwell = name, goal, False, 0.0
        r.set_path(path)
        return True

    def new_order(self, r):
        self.orders += 1
        r.order, r.operator = f"W-{self.orders}", False
        taken, shut = self.taken(r), self.shut()
        slots = [s for s in world.SLOTS if s[:2] not in shut and s not in taken]
        wave = [s for s in slots if s[:2] in self.rush]
        if wave and self.rng.random() < 0.7:
            wave = [s for s in wave if s[:2] == self.rush[0]] or wave
        slots = wave or slots
        ends = [s for s in (*world.PICKS, *world.PICKS, *world.DOCKS) if s not in taken]
        slot = str(self.rng.choice(slots))
        end = str(self.rng.choice(ends)) if ends else "P1"
        r.legs = [(slot, world.SLOTS[slot], self.rng.uniform(14, 22) if wave else self.rng.uniform(7, 15)), (end, world.STATIONS[end], self.rng.uniform(5, 10))]
        self.next_leg(r)

    def next_leg(self, r):
        while r.legs:
            name, goal, dwell = r.legs[0]
            if self.send(r, name, goal):
                return
            r.legs.pop(0)
        r.path, r.goal_name = None, ""

    def arrive(self, r, dt):
        if r.charging:
            if r.battery >= 92:
                r.charging = False
                self.log("info", r, "Charged to 92 percent, back to work")
                self.new_order(r)
            return
        if r.goal_name in world.CHARGERS:
            r.charging, r.cell_fault, r.low, r.operator = True, False, False, False
            r.path = None
            self.log("info", r, f"Charging at {r.goal_name}")
            return
        if r.operator:
            r.dwell += dt
            if r.dwell > 20:
                self.new_order(r)
            return
        if r.legs:
            r.dwell += dt
            if r.dwell >= r.legs[0][2]:
                r.legs.pop(0)
                r.dwell = 0.0
                if r.legs:
                    self.next_leg(r)
                    return
        if not r.legs:
            if r.battery < AUTO_CHARGE and not r.cell_fault and self.to_charger(r):
                return
            self.new_order(r)

    def to_charger(self, r):
        taken = self.taken(r)
        free = [c for c in world.CHARGERS if c not in taken]
        free.sort(key=lambda c: math.hypot(world.CHARGERS[c][0] - r.x, world.CHARGERS[c][1] - r.y))
        for c in free:
            if self.send(r, c, world.CHARGERS[c]):
                r.legs, r.order, r.operator = [], "", False
                return True
        return False

    # Motion ------------------------------------------------------------------

    def step(self, dt):
        self.t += dt
        # Who is how far from which aisle: robots line up for an aisle in this order, a robot length apart.
        self.line = {r.id: r.next_aisle() if r.path is not None and not r.charging else None for r in self.robots}
        for r in self.robots:
            self.step_robot(r, dt)
            r.power(dt)
            r.avg += (-r.rate - r.avg) * min(1, dt / (8 if r.cell_fault or r.charging else 40))
        self.faults()
        self.waves()
        self.untangle()
        for r in self.robots:
            if not r.silent_until:
                r.halted = self.stopped
            self.settle(r)
        if self.t >= self.next_speed:
            self.next_speed = self.t + SPEED_S
            for r in self.robots:
                self.speeds[r.id].append((self.t, r.run[0] / max(r.run[1], 1e-6)))
                r.run = [0.0, 0.0]
        if self.t >= self.next_level:
            self.next_level = self.t + 10
            self.changed = True
            for r in self.robots:
                self.levels[r.id].append((self.t, r.battery))
                for dq in (self.levels[r.id], self.states[r.id], self.speeds[r.id]):
                    while len(dq) > 1 and dq[1][0] < self.t - KEEP_S:
                        dq.popleft()

    def step_robot(self, r, dt):
        r.held_by, r.wait_on, limit = None, 0, 1e9
        still = r.halted or r.paused or r.fault or r.battery <= 0
        if r.recover_until:
            self.recovering(r, dt)
            return
        if still:
            r.v = max(0.0, r.v - 3 * dt)
            r.s = min(r.s + r.v * dt, r.arc[-1]) if r.path is not None and r.v > 0 else r.s
            if r.v > 0 and r.path is not None:
                r.x, r.y = r.at(r.s)
            r.w = 0.0
            return
        if r.path is None or (r.left < 0.06 and abs(wrap(r.goal[2] - r.yaw)) < 0.08):
            r.v = r.w = 0.0
            self.arrive(r, dt)
            return
        ahead = self.line[r.id]
        if ahead:
            d, a = ahead
            owner = self.locks.get(a)
            line = sorted((v[0], k) for k, v in self.line.items() if v and v[1] == a and v[0] < 9)
            rank = line.index((d, r.id)) if (d, r.id) in line else 0
            if d < 2.2 and owner is None and rank == 0:
                self.locks[a] = r.id
                r.aisle_lock.add(a)
            else:
                limit = max(0.0, d - 1.0 - 1.7 * rank)
                if d < 2.4 + 1.7 * rank and (owner or rank):
                    r.held_by, r.wait_on = f"aisle {a}", line[rank - 1][1] if rank else owner
        here = world.aisle_at(r.x, r.y, 0.5)
        for a in list(r.aisle_lock):
            i = int(np.searchsorted(r.arc, r.s))
            if a != here and a not in r.aisles[i:i + 14]:
                r.aisle_lock.discard(a)
                if self.locks.get(a) == r.id:
                    del self.locks[a]
        limit = self.neighbours(r, limit, dt)
        for p in self.pallets:
            dx, dy = p[0] - r.x, p[1] - r.y
            f = dx * math.cos(r.yaw) + dy * math.sin(r.yaw)
            side = -dx * math.sin(r.yaw) + dy * math.cos(r.yaw)
            i = int(np.searchsorted(r.arc, r.s))
            # Only a pallet on the path counts: a robot on its detour turns away from one right in front of it.
            on_path = len(r.path) > i and np.hypot(*(r.path[i:i + 16] - p[:2]).T).min() < 0.8
            if on_path and 0 < f < 4 and abs(side) < 1.0:
                limit = min(limit, max(0.0, f - 1.3))
                if f < 1.9 and r.v < 0.1 and not r.fault:
                    r.fault, r.fault_t, r.pallet, r.fix_at = "blocked", self.t, p, p[3]
                    self.log("error", r, f"Path blocked in aisle {p[2]}, waiting for a decision")
        r.move(dt, limit)
        if r.held_by and r.v < 0.15:
            r.held_t += dt
            if r.held_t > 30 and r.held_by.startswith("aisle") and int(r.held_t * 10) % 100 == 0:
                self.next_leg(r)
        elif r.v > 0.3:
            r.held_t = 0.0

    def neighbours(self, r, limit, dt):
        c, s = math.cos(r.yaw), math.sin(r.yaw)
        want = 0.0
        inside = world.aisle_at(r.x, r.y, 1.0)
        for q in self.robots:
            if q is r or q.charging:
                continue
            dx, dy = q.x - r.x, q.y - r.y
            f, side = dx * c + dy * s, -dx * s + dy * c
            if not (-0.6 < f < 3.2 and abs(side) < 1.1):
                continue
            if q is r.ignore and self.t < r.ignore_until:
                if not inside:
                    want = -1.05 if side > 0 else 1.05
                continue
            if f <= 0.2 or abs(side) > 0.85:
                continue
            back = -dx * math.cos(q.yaw) - dy * math.sin(q.yaw)
            facing = back > 0.2 and abs(wrap(q.yaw - r.yaw)) > 1.9
            if facing and r.id < q.id:
                want = -1.0 if not inside else 0.0
                continue
            gap = max(0.0, f - 1.45)
            if gap < limit:
                limit = gap
                if gap < 0.6:
                    r.held_by, r.wait_on = f"AMR {q.id:02d} ahead", q.id
                    stuck = q.held_by or q.fault or q.paused
                    same = self.line[r.id] and self.line[q.id] and self.line[r.id][1] == self.line[q.id][1]
                    if not same and r.held_t > (5 if stuck else 9) and (not inside or r.held_t > 25):
                        r.ignore, r.ignore_until = q, self.t + 7
        r.lat += float(np.clip(want - r.lat, -0.6 * dt, 0.6 * dt))
        return limit

    def waves(self):
        """Now and then a batch of orders lands in two neighbouring aisles and the fleet has to queue for them."""
        if self.rush and self.t > self.rush_until:
            self.rush = ()
        if self.t < self.next_rush:
            return
        block, k = str(self.rng.choice(["A", "B"])), int(self.rng.integers(1, 4))
        self.start_wave((f"{block}{k}", f"{block}{k + 1}"))

    def start_wave(self, aisles):
        self.rush, self.rush_until = aisles, self.t + self.rng.uniform(110, 150)
        self.next_rush = self.t + self.rng.uniform(250, 310)
        self.log("info", None, f"Order wave in aisles {aisles[0]} and {aisles[1]}")
        for r in self.robots:
            if len(r.legs) == 2 and r.left > 4 and not (r.fault or r.low or r.paused or r.aisle_lock or world.aisle_at(r.x, r.y, 1)):
                self.new_order(r)

    def untangle(self):
        """Two robots that wait for each other, directly or round a corner, never clear by themselves: one of them drives round the other."""
        by_id = {r.id: r for r in self.robots}
        for r in self.robots:
            if r.held_t < 6 or not r.held_by or r.held_by.startswith("aisle"):
                continue
            seen, q = [], r
            while q and q.id not in seen:
                seen.append(q.id)
                q = by_id.get(q.wait_on)
            if q is r:
                r.ignore, r.ignore_until, r.held_t = by_id[r.wait_on], self.t + 8, 0.0

    def place(self, r):
        """The aisle a waiting robot queues for, through the robots ahead of it; empty when no aisle is the cause."""
        seen = set()
        while r and r.id not in seen:
            seen.add(r.id)
            if r.held_by and r.held_by.startswith("aisle"):
                return r.held_by[6:]
            r = next((q for q in self.robots if q.id == r.wait_on), None)
        return ""

    # Faults ------------------------------------------------------------------

    def recovering(self, r, dt):
        r.yaw = wrap(r.yaw + 0.95 * dt)
        r.w, r.v = 0.95, 0.0
        if self.t >= r.recover_until:
            r.recover_until, r.w = 0.0, 0.0
            self.relocated(r)

    def relocated(self, r):
        r.est[:] = 0
        r.fault = None
        self.log("info", r, "Position found again, carrying on")

    def faults(self):
        for p in [p for p in self.pallets if self.t > p[3]]:
            self.pallets.remove(p)
            self.log("info", None, f"Floor staff cleared aisle {p[2]}")
            for r in self.robots:
                if r.pallet is p:
                    r.pallet = None
                    if r.fault == "blocked":
                        r.fault = None
        for r in self.robots:
            if r.fault == "localisation" and self.t > r.fix_at and not r.recover_until:
                self.relocated(r)
            if not r.low and not r.charging and r.goal_name not in world.CHARGERS and (r.battery < RESERVE or (r.cell_fault and r.battery < 5 * r.avg)):
                r.low, r.fault_t = True, self.t
                self.log("warn", r, "Battery is draining three times faster than normal" if r.cell_fault else "Battery below reserve")
            if r.battery <= 0 and r.state == "fault" and self.t - r.since > 100 and not r.fault:
                r.battery, r.cell_fault, r.low = 60.0, False, False
                self.log("info", r, "Floor staff swapped the battery")
            if r.low and self.t - r.fault_t > 170 and not r.fault and not r.paused:
                self.to_charger(r)
                r.low = False
        if self.t < self.next_fault or self.stopped:
            return
        self.next_fault = self.t + self.rng.uniform(55, 95)
        active = sum(bool(r.fault) for r in self.robots)
        if active >= 2:
            return
        kind = ("blocked", "localisation", "battery", "silent")[self.kind % 4]
        self.kind += 1
        fit = [r for r in self.robots if not (r.fault or r.low or r.cell_fault or r.paused or r.charging or r.operator or r.silent_until)]
        self.rng.shuffle(fit)
        getattr(self, f"cause_{kind}")(fit)

    def cause_blocked(self, fit):
        for r in fit:
            if r.path is None or self.pallets:
                continue
            i = int(np.searchsorted(r.arc, r.s))
            for k in range(i + 12, len(r.aisles) - 10):
                a = r.aisles[k]
                if a and a == r.aisles[min(k + 8, len(r.aisles) - 1)] and a == r.aisles[k - 8]:
                    others = [q for q in self.robots if q is not r and world.aisle_at(q.x, q.y, 1) == a]
                    if others:
                        break
                    x, y = r.path[k]
                    self.pallets.append([float(x), float(y) + 0.1, a, self.t + self.rng.uniform(170, 230)])
                    return
        self.next_fault = self.t + 3
        self.kind -= 1

    def cause_localisation(self, fit):
        for r in fit:
            if r.v > 0.4:
                side = self.rng.choice((-1, 1), 2)
                r.est = np.array([side[0] * self.rng.uniform(0.7, 1.2), side[1] * self.rng.uniform(0.7, 1.1), side[0] * self.rng.uniform(0.2, 0.4)])
                r.fault, r.fault_t, r.fix_at = "localisation", self.t, self.t + self.rng.uniform(150, 210)
                self.log("error", r, "Laser scan no longer matches the map, stopped")
                return
        self.next_fault = self.t + 3
        self.kind -= 1

    def cause_battery(self, fit):
        fit = [r for r in fit if r.goal_name not in world.CHARGERS and r.battery > 20]
        if fit:
            min(fit, key=lambda r: r.battery).cell_fault = True

    def cause_silent(self, fit):
        if fit:
            fit[0].silent_until = self.t + self.rng.uniform(14, 22)

    # What a robot says -------------------------------------------------------

    def settle(self, r):
        if r.silent_until and self.t > r.silent_until:
            r.silent_until = 0.0
            self.log("warn", r, "Radio link back")
        state = self.describe(r)
        if state != r.state:
            r.state, r.since = state, self.t
            self.states[r.id].append((self.t, state, self.place(r) if state == "waiting" else ""))
            self.changed = True
        elif state == "waiting" and not self.states[r.id][-1][2] and self.place(r):
            self.states[r.id][-1] = (*self.states[r.id][-1][:2], self.place(r))
            self.changed = True

    def describe(self, r):
        """Sets level, message and the action that would help; returns the state."""
        r.level, r.action = 0, ""
        to = r.goal_name
        if r.silent_until:
            return "silent"
        if r.battery <= 0:
            r.level, r.message = 2, "Battery empty, floor staff have to swap it"
            return "fault"
        if r.fault == "localisation":
            r.level, r.action = 2, "" if r.recover_until else "relocalise"
            r.message = "Turning to find its position" if r.recover_until else "Lost its position, scan does not match the map"
            return "fault"
        if r.fault == "blocked":
            r.level, r.action, r.message = 2, "detour", f"Pallet blocks aisle {r.pallet[2]}"
            return "blocked"
        # A robot that already stands in front of trouble keeps saying so during a fleet stop.
        if r.halted:
            r.message = "Held by the fleet stop"
            return "stopped"
        if r.paused:
            r.message = "Paused from the console"
            return "paused"
        if r.low:
            r.level, r.action = 1, "charge"
            r.message = "Battery draining fast, will not finish" if r.cell_fault else "Battery below reserve"
        if r.charging:
            r.message = f"Charging at {to}"
            return "charging"
        if r.held_by and r.held_t > 1.2:
            if not r.low:
                other = next((q for q in self.robots if q.id == r.wait_on), None)
                if not r.held_by.startswith("aisle"):
                    r.message = f"Waiting behind AMR {r.wait_on:02d}"
                elif other and self.locks.get(r.held_by[6:]) != other.id:
                    r.message = f"In line for {r.held_by}, behind AMR {other.id:02d}"
                elif other and world.aisle_at(other.x, other.y, 0.3) == r.held_by[6:]:
                    r.message = f"Waiting for {r.held_by}, AMR {other.id:02d} is in it"
                else:
                    r.message = f"Waiting for {r.held_by}" + (f", AMR {other.id:02d} goes first" if other else "")
            return "waiting"
        if r.state == "waiting" and r.v < 0.2 and r.held_by:
            return "waiting"
        moving = r.left > 0.1
        if not r.low:
            if r.operator:
                r.message = f"On its way to {to}" if moving else f"At {to}, back to orders in {max(0, 20 - r.dwell):.0f} s"
            elif to in world.CHARGERS:
                r.message = f"Going to charge at {to}"
            elif moving:
                r.message = f"Driving to {'shelf ' if to in world.SLOTS else ''}{to}"
            else:
                r.message = f"Picking at {to}" if to in world.SLOTS else f"Unloading at {to}"
        return "driving" if moving else "handling"

    # Operator commands -------------------------------------------------------

    def goal(self, r, x, y, yaw):
        near = [n for n, g in world.STATIONS.items() if math.hypot(g[0] - x, g[1] - y) < 0.8]
        name = near[0] if near else "your goal"
        if near:
            x, y, yaw = world.STATIONS[name]
        if world.nearest_node(x, y) is None or not world.clear(x, y, 0.4):
            self.log("warn", r, f"Goal refused: {x:.1f}, {y:.1f} is inside a rack or a wall")
            return False
        if r.fault == "localisation":
            self.log("warn", r, "Goal refused: position unknown")
            return False
        was, r.fault = r.fault, None
        held = {p.goal_name: p for p in self.robots if p is not r}
        if name in held and name in world.STATIONS:
            r.fault = was
            self.log("warn", r, f"Goal refused: {name} is taken by AMR {held[name].id:02d}")
            return False
        if not self.send(r, name, (x, y, yaw), any_way=was == "blocked"):
            r.fault = was
            self.log("warn", r, "Goal refused: no free path")
            return False
        r.legs, r.order, r.operator = [], "", True
        self.log("info", r, f"Goal accepted: {name}, {r.left:.0f} m away")
        return True

    def pause(self, r, on):
        r.paused = on
        self.log("info", r, "Paused" if on else "Resumed")
        return True, "Paused" if on else "Resumed"

    def charge(self, r):
        if r.fault == "localisation":
            return False, "Cannot drive: position unknown"
        if r.charging or r.goal_name in world.CHARGERS:
            return False, "Already going to charge"
        was, r.fault = r.fault, None
        if not self.to_charger(r):
            r.fault = was
            return False, "Every charger is taken"
        r.low = False
        self.log("info", r, f"Sent to charger {r.goal_name}")
        return True, f"Going to {r.goal_name}"

    def recover(self, r):
        if r.fault == "localisation":
            r.recover_until = self.t + 6.6
            return True, "Turning on the spot to find its position"
        if r.fault == "blocked":
            r.fault = None
            if r.legs and self.send(r, r.legs[0][0], r.legs[0][1], any_way=True):
                text = "Detour approved"
            elif r.goal and self.send(r, r.goal_name, r.goal, any_way=True):
                text = "Detour approved"
            else:
                self.new_order(r)
                text = "No way round, order handed back"
            self.log("info", r, text)
            return True, text
        return False, "Nothing to recover"

    def initial_pose(self, r, x, y, yaw):
        if r.fault != "localisation":
            return
        off, turn = math.hypot(x - r.x, y - r.y), abs(wrap(yaw - r.yaw))
        if off < 1.2 and turn < 0.6:
            self.relocated(r)
        else:
            r.est[:] = (x - r.x, y - r.y, wrap(yaw - r.yaw))
            self.log("warn", r, "The scan does not match at that pose, still lost")

    def stop(self, on):
        self.stopped = on
        self.log("warn" if on else "info", None, "Fleet stop" if on else "Fleet released")
        deaf = [f"{r.id:02d}" for r in self.robots if r.silent_until]
        what = "Stop" if on else "Release"
        if deaf:
            return True, f"{what} sent, no link to AMR {' and '.join(deaf)}: it follows when the link is back"
        return True, f"{what} received by all {len(self.robots)} robots"
