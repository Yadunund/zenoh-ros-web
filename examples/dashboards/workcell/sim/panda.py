# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""Kinematics and static dynamics of the Panda arm, from the joint origins of its URDF."""

import numpy as np

HALF_PI = np.pi / 2
# Joint origins: roll about x, then translation in the parent frame.
ORIGINS = [
    (0.0, (0, 0, 0.333)),
    (-HALF_PI, (0, 0, 0)),
    (HALF_PI, (0, -0.316, 0)),
    (HALF_PI, (0.0825, 0, 0)),
    (-HALF_PI, (-0.0825, 0.384, 0)),
    (HALF_PI, (0, 0, 0)),
    (HALF_PI, (0.088, 0, 0)),
]
# Grasp point between the fingertips, from joint 7: flange, hand, then 0.1034 m along the hand.
TOOL_OFFSET = np.array([0.0, 0.0, 0.107 + 0.1034])
HAND_YAW = -np.pi / 4
MASS = np.array([4.97, 0.65, 3.23, 3.59, 1.23, 1.67, 0.74 + 0.73])
COM = np.array(
    [
        [0.0039, 0.0021, -0.0476],
        [-0.0031, -0.0287, 0.0035],
        [0.0275, 0.0392, -0.0665],
        [-0.0532, 0.1044, 0.0275],
        [-0.0119, 0.0411, -0.0384],
        [0.0601, -0.0141, -0.0105],
        [0.0052, -0.0021, 0.105],
    ]
)
# Effective joint inertias (kg m2) and viscous and Coulomb friction, lumped per joint.
INERTIA = np.array([1.2, 1.5, 0.9, 0.9, 0.15, 0.12, 0.04])
VISCOUS = np.array([1.6, 1.6, 1.2, 1.2, 0.5, 0.4, 0.3])
COULOMB = np.array([0.5, 0.5, 0.4, 0.4, 0.2, 0.18, 0.12])
LOWER = np.array([-2.8973, -1.7628, -2.8973, -3.0718, -2.8973, -0.0175, -2.8973])
UPPER = np.array([2.8973, 1.7628, 2.8973, 0.0175, 2.8973, 3.7525, 2.8973])
HOME = np.array([0.0, -0.785, 0.0, -2.356, 0.0, 1.571, 0.785])
GRAVITY = 9.81


def _rot_x(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


_ROLL = [_rot_x(r) for r, _ in ORIGINS]
_TRANS = [np.array(p, dtype=float) for _, p in ORIGINS]
_CH, _SH = np.cos(HAND_YAW), np.sin(HAND_YAW)
_HAND = np.array([[_CH, -_SH, 0], [_SH, _CH, 0], [0, 0, 1]])
TOOL_DOWN = np.diag([1.0, -1.0, -1.0])


class Frames:
    """Joint axes, origins and link rotations for one configuration."""

    def __init__(self, q):
        r, p = np.eye(3), np.zeros(3)
        self.axes, self.origins, self.rots = np.zeros((7, 3)), np.zeros((7, 3)), []
        for i in range(7):
            p = p + r @ _TRANS[i]
            c, s = np.cos(q[i]), np.sin(q[i])
            r = r @ _ROLL[i] @ np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
            self.axes[i], self.origins[i] = r[:, 2], p
            self.rots.append(r)
        self.tool = p + r @ TOOL_OFFSET
        self.tool_rot = r @ _HAND

    def jacobian(self):
        return np.vstack([np.cross(self.axes, self.tool - self.origins).T, self.axes.T])

    def gravity(self):
        """Joint torques that hold the links up."""
        tau = np.zeros(7)
        for j in range(7):
            com = self.origins[j] + self.rots[j] @ COM[j]
            arm = com - self.origins[: j + 1]
            # z component of axis x arm, times weight, is d(potential)/dq.
            lift = self.axes[: j + 1, 0] * arm[:, 1] - self.axes[: j + 1, 1] * arm[:, 0]
            tau[: j + 1] += MASS[j] * GRAVITY * lift
        return tau


def solve_ik(q, target, iterations=3, damping=1e-3):
    """Damped least squares from `q` to a tool-down pose at `target`, with a pull to the home posture in the null space."""
    for _ in range(iterations):
        f = Frames(q)
        rot_err = 0.5 * sum(np.cross(f.tool_rot[:, k], TOOL_DOWN[:, k]) for k in range(3))
        err = np.concatenate([target - f.tool, rot_err])
        jac = f.jacobian()
        pinv = jac.T @ np.linalg.inv(jac @ jac.T + damping**2 * np.eye(6))
        q = q + pinv @ err + (np.eye(7) - pinv @ jac) @ (0.02 * (HOME - q))
        q = np.clip(q, LOWER, UPPER)
    return q
