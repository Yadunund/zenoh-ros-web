# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""The pick and insert process: phases, contact, faults and natural variation, one tick at a time.

Metres and newtons in the base frame of the arm; insertion depth in millimetres. The process is a generator that yields
once per tick, so `Cell.step` advances it by `DT` whatever the clock: real time, or faster to make a history.
"""

import numpy as np

import panda

DT = 0.02
APPROACH, GRASP, LIFT, ALIGN, INSERT, RETREAT, HELD, STOPPED, RECOVER = range(9)
PHASES = ["approach", "grasp", "lift", "align", "insert", "retreat", "held", "stopped", "recover"]

TRAY = np.array([0.42, -0.27])
HOUSING = np.array([0.48, 0.20])
REJECT = np.array([0.26, 0.42])
PITCH = 0.07
PEG_LENGTH = 0.07
GRIP_UP = 0.05  # grasp point above the foot of the peg
TRAY_FLOOR = 0.010
HOUSING_TOP = 0.045
BORE = 30.0  # mm
TRAVEL_Z = 0.24
OPEN, CLOSED_ON_PEG = 0.026, 0.012
SEARCH_FORCE, STOP_FORCE, SEATED_FORCE = 35.0, 60.0, 20.0
INSERT_SPEED = 12.0  # mm/s
PART_MASS = 0.35
COLUMNS = (
    ["t", "phase", "rate"]
    + [f"q{i}" for i in range(1, 8)]
    + ["finger"]
    + [f"tau{i}" for i in range(1, 8)]
    + ["fx", "fy", "fz", "tx", "ty", "tz", "px", "py", "pz", "tilt"]
)


def slot_xy(origin, slot):
    return origin + PITCH * np.array([slot % 3 - 1.0, slot // 3 - 0.5])


def smooth(s):
    return s**3 * (10 - 15 * s + 6 * s * s)


class Cell:
    def __init__(self, seed):
        self.rng = np.random.default_rng(seed)
        self.time = 0.0
        self.speed, self.rate = 1.0, 0.0
        self.running = True
        self.armed = ""  # fault waiting for its phase: "", "misalignment" or "slip"
        self.operator_s = None  # seconds until a simulated operator resets a stop; None waits for the reset service
        self.still = 0
        self.reset_asked = False
        self.cycle, self.phase, self.attempt = 0, APPROACH, 0
        self.reason = ""
        self.pallet = list("......")
        self.q = panda.HOME.copy()
        self.qd = np.zeros(7)
        self.qdd = np.zeros(7)
        self.tool = panda.Frames(self.q).tool
        self.finger = OPEN
        self.contact = np.zeros(3)
        self.force_noise = np.zeros(3)
        self.force = np.zeros(3)
        self.tau = np.zeros(7)
        self.part, self.tilt, self.held = np.zeros(3), 0.0, False
        self.cycle_start = 0.0
        self.rows = []
        self.stopped = None  # start time and rows of the running cycle, set once when a protective stop begins
        self.finished = []  # reports of cycles ended since the caller last emptied it
        self.script = {}  # cycle number to natural event, for a scripted history
        self.process = self._run()
        self._ticks = 0

    # ---- one tick ----

    def step(self):
        self.time += DT
        wanted = self.speed if self.running and self.phase != STOPPED else 0.0
        self.rate += np.clip(wanted - self.rate, -3 * DT, 3 * DT)
        tool_before = self.tool
        next(self.process)
        q = panda.solve_ik(self.q, self.tool)
        qd = (q - self.q) / DT
        self.qdd += 0.25 * ((qd - self.qd) / DT - self.qdd)
        self.q, self.qd = q, qd
        if self.held:
            self.part = self.tool - np.array([0, 0, GRIP_UP])
        self._sense((self.tool - tool_before) / DT)
        self._record()

    def _sense(self, velocity):
        f = panda.Frames(self.q)
        self.force_noise += 0.35 * (self.rng.normal(0, 0.28, 3) - self.force_noise) + 0.02 * velocity * self.rng.normal(0, 8, 3)
        # The sensor is tared for a part in the hand, so a lost part reads as a lift of its weight.
        carrying = self.phase in (LIFT, ALIGN, INSERT) and not self.held and self.finger < CLOSED_ON_PEG + 1e-3
        tare = np.array([0, 0, PART_MASS * panda.GRAVITY if carrying else 0.0])
        self.force = self.contact + self.force_noise + tare
        load = self.contact - np.array([0, 0, PART_MASS * panda.GRAVITY if self.held else 0.0])
        self.tau = (
            f.gravity()
            - f.jacobian()[:3].T @ load
            + panda.INERTIA * self.qdd
            + panda.VISCOUS * self.qd
            + panda.COULOMB * np.tanh(self.qd / 0.01)
            + self.rng.normal(0, [0.25, 0.3, 0.2, 0.2, 0.07, 0.06, 0.05])
        )

    def shown_phase(self):
        return HELD if not self.running and self.rate < 0.02 and self.phase != STOPPED else self.phase

    def _record(self):
        phase = self.shown_phase()
        self._ticks += 1
        # A still arm is sampled at 5 Hz, and at 1 Hz after ten seconds.
        self.still = self.still + 1 if phase in (HELD, STOPPED) else 0
        if self.still and self._ticks % (10 if self.still < 500 else 50):
            return
        self.rows.append(
            [self.time - self.cycle_start, phase, self.rate, *self.q, self.finger, *self.tau, *self.force, *self.tool, *self.part, self.tilt]
        )

    # ---- the process ----

    def _wait(self, seconds):
        done = 0.0
        while done < seconds:
            done += DT * self.rate
            yield

    def _move(self, target, seconds, arc=0.0):
        start, s = self.tool.copy(), 0.0
        target = np.asarray(target, dtype=float)
        seconds *= self.rng.normal(1.0, 0.025)
        while s < 1.0:
            s = min(1.0, s + DT * self.rate / seconds)
            e = smooth(s)
            self.tool = start + (target - start) * e + np.array([0, 0, arc * np.sin(np.pi * e) ** 2])
            yield

    def _fingers(self, target, seconds):
        start, s = self.finger, 0.0
        while s < 1.0:
            s = min(1.0, s + DT * self.rate / seconds)
            self.finger = start + (target - start) * smooth(s)
            yield

    def _drop(self):
        """Lets the part fall where it is, while the arm goes on."""
        self.held = False
        self.velocity_z = 0.0

    def _fall(self, floor):
        if self.part[2] > floor:
            self.velocity_z -= panda.GRAVITY * DT
            self.part = self.part + np.array([0, 0, self.velocity_z * DT])
            self.part[2] = max(self.part[2], floor)
            self.tilt = min(np.pi / 2, self.tilt + 6 * DT)

    def _take(self, kind):
        """Whether the fault `kind` happens now: injected, scripted or by chance."""
        if self.armed == kind:
            self.armed = ""
            return True
        return self.script.get(self.cycle) == kind

    def _run(self):
        while True:
            yield from self._cycle()

    def _cycle(self):
        rng = self.rng
        slot = self.cycle % 6
        if slot == 0:
            self.pallet = list("......")
        self.cycle += 1
        before = "".join(self.pallet)
        self.cycle_start, self.rows = self.time, []
        self.attempt, self.reason, self.tilt, self.held = 0, "", 0.0, False
        pick, place = slot_xy(TRAY, slot), slot_xy(HOUSING, slot)
        self.part = np.array([*pick, TRAY_FLOOR])
        grip_z = TRAY_FLOOR + GRIP_UP

        self.phase = APPROACH
        yield from self._move([*pick, 0.15], 2.1, arc=0.03)

        self.phase = GRASP
        yield from self._move([*pick, grip_z], 0.9)
        yield from self._fingers(CLOSED_ON_PEG, 0.4)
        if self._take("regrip") or (not self.script and rng.random() < 0.05):
            self.reason = "The gripper did not confirm the grasp and closed again"
            yield from self._fingers(OPEN, 0.5)
            yield from self._wait(0.5)
            yield from self._fingers(CLOSED_ON_PEG, 0.7)
        yield from self._wait(0.2)
        self.held = True

        self.phase = LIFT
        yield from self._move([*pick, TRAVEL_Z - 0.04], 0.9)
        slips = self._take("slip") or (not self.script and rng.random() < 0.03)
        above = np.array([*place, HOUSING_TOP + GRIP_UP + 0.05])
        ticks = 0
        for _ in self._move(above, 2.0, arc=0.05):
            ticks += self.rate > 0.1
            if slips and ticks == 55:
                self._drop()
            if not self.held:
                self.finger = max(0.0, self.finger - 0.06 * DT)
                self._fall(0.012)
            yield

        self.phase = ALIGN
        yield from self._move([*place, HOUSING_TOP + GRIP_UP + 0.003], 0.9)
        yield from self._wait(0.35)

        self.phase = INSERT
        outcome = yield from self._insert(place)
        if outcome == "failed" and self.held:
            yield from self._stop_and_recover()
        else:
            self.phase = RETREAT
            if self.held:
                self.held = False
                self.part = np.array([*place, HOUSING_TOP - BORE / 1000])
            self.contact = np.zeros(3)
            yield from self._fingers(OPEN, 0.35)
            yield from self._move([*place, 0.17], 0.8)
        self.pallet[slot] = "x" if outcome == "failed" else "i"
        self.finished.append(
            {
                "id": self.cycle, "start": self.cycle_start, "end": self.time, "outcome": outcome, "reason": self.reason,
                "attempts": self.attempt, "slot": slot, "pallet": before, "rows": np.array(self.rows, dtype=np.float32),
            }
        )

    def _insert(self, place):
        rng = self.rng
        angle = rng.uniform(0, 2 * np.pi)
        size, persistent = min(0.6, rng.rayleigh(0.22)), False
        if self._take("misalignment"):
            size, persistent = rng.uniform(1.5, 1.8), True
        elif self._take("offset") or (not self.script and rng.random() < 0.12):
            size = rng.uniform(0.95, 1.35)
        offset = size * np.array([np.cos(angle), np.sin(angle)])
        rub = rng.normal(1.0, 0.09)
        top = HOUSING_TOP + GRIP_UP
        command, over = -3.0, 0.0
        while True:
            self.attempt += 1
            stiff = 45.0 if self.attempt > 2 else 10.0
            wedge = 15.0 - 3.6 * np.hypot(*offset)
            while True:
                command += INSERT_SPEED * self.rate * DT
                e = float(np.hypot(*offset))
                jammed = self.held and e > 0.8 and command > wedge
                depth = wedge + 0.12 * (command - wedge) if jammed else command
                depth = min(depth, BORE)
                fz, lateral = 0.0, 0.0
                if self.held and depth > 0:
                    chamfer = np.exp(-(((depth - 1.2) / 0.9) ** 2)) * (2.5 + 7 * e)
                    bore = 1 - np.exp(-depth / 2.5)
                    fz = rub * (chamfer + bore * (2.2 + 0.05 * depth + 5.0 * e * depth / BORE))
                    lateral = bore * 6.0 * e
                    if jammed:
                        fz += stiff * (command - wedge)
                        lateral += 0.35 * stiff * (command - wedge)
                    fz += 14.0 * max(0.0, command - (BORE - 0.6))
                side = -offset / max(e, 1e-6) * lateral
                self.contact = np.array([side[0], side[1], fz])
                self.tool = np.array([*place, top - depth / 1000])
                yield
                if fz > STOP_FORCE:
                    self.reason = f"Axial force reached {fz:.0f} N at {depth:.0f} mm, above the {STOP_FORCE:.0f} N protective limit"
                    return "failed"
                over = over + DT if fz > SEARCH_FORCE else 0.0
                if jammed and over > 0.06 and self.attempt <= 2:
                    break
                if command >= BORE and (fz > SEATED_FORCE or not self.held):
                    if not self.held:
                        self.reason = "The bore bottomed out with no contact force: the part was lost on the way"
                        return "failed"
                    if self.attempt > 1:
                        self.reason = f"Seated after {self.attempt - 1} search {'pass' if self.attempt == 2 else 'passes'}"
                        return "retry"
                    return "ok"
            # Back off, then circle to find the bore.
            back = max(wedge - 6.0, 1.0)
            while depth > back:
                depth -= 18 * self.rate * DT
                self.contact = self.contact * 0.8
                self.tool = np.array([*place, top - depth / 1000])
                yield
            turn = 0.0
            while turn < 1.0:
                turn += DT * self.rate / 1.5
                r = 0.0012 * min(1.0, 2 * turn)
                swing = 4 * np.pi * turn
                self.tool = np.array([place[0] + r * np.cos(swing), place[1] + r * np.sin(swing), top - depth / 1000])
                push = 3.5 + 2 * np.hypot(*offset)
                self.contact = np.array([-push * np.cos(swing), -push * np.sin(swing), 5.0])
                yield
            offset = offset * (0.97 if persistent else 0.4)
            command = depth

    def _stop_and_recover(self):
        self.phase, self.reset_asked = STOPPED, False
        held_force = self.contact.copy()
        # The last row again, marked as stopped: the recording says when the stop began.
        self.rows.append([self.time - self.cycle_start, STOPPED, 0.0, *self.rows[-1][3:]])
        self.stopped = {"start": self.cycle_start, "rows": np.array(self.rows, dtype=np.float32)}
        waited = 0.0
        while not self.reset_asked and (self.operator_s is None or waited < self.operator_s):
            waited += DT
            self.contact = held_force * (0.72 + 0.28 * np.exp(-waited / 0.6))
            yield
        self.reset_asked = False
        self.phase = RECOVER
        x, y = self.tool[0], self.tool[1]
        for _ in self._move([x, y, 0.2], 1.4):
            self.contact = self.contact * 0.93
            yield
        self.contact = np.zeros(3)
        yield from self._move([*REJECT, 0.17], 1.5, arc=0.04)
        self._drop()
        start = self.finger
        for _ in self._fingers(OPEN, 0.4):
            self._fall(0.02)
            yield
        self.finger = max(start, OPEN)


def make_history(cell, script, cycles):
    """Runs `cycles` cycles at once, with the events `script` names, and returns their reports."""
    cell.script, cell.operator_s = {0: "", **script}, 7.0
    while len(cell.finished) < cycles:
        cell.step()
    cell.operator_s, cell.script = None, {}
    cell.stopped = None
    reports, cell.finished = cell.finished, []
    return reports
