# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""The simulated world: a hospital corridor, a person walking ahead, a camera and a lidar that see them."""
import math
import threading

import numpy as np

W, H = 480, 300
F = 330.0
CX, CY = W / 2, H / 2 - 18
CAM_HEIGHT = 1.15
HALF_WIDTH, CEILING = 1.9, 2.7
PERSON_HEIGHT = 1.74


class World:
    """Robot odometry along the corridor, and the person's position as a function of time."""

    def __init__(self):
        self.lock = threading.Lock()
        self.travel = 0.0
        self.speed = 0.0

    @staticmethod
    def person(t):
        """Person in the camera frame: x right, z forward (m), and the lateral velocity (m/s)."""
        w = 2 * math.pi / 5.6
        x = 1.12 * math.sin(w * t) + 0.10 * math.sin(2.3 * w * t + 1.0)
        vx = 1.12 * w * math.cos(w * t) + 0.23 * w * math.cos(2.3 * w * t + 1.0)
        z = 3.35 + 0.55 * math.sin(2 * math.pi * t / 17.0)
        return x, z, vx


def _rays():
    u, v = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
    dx, dy = (u - CX) / F, (v - CY) / F
    with np.errstate(divide="ignore"):
        tx = HALF_WIDTH / np.abs(dx)
        ty = np.where(dy > 0, CAM_HEIGHT / dy, (CEILING - CAM_HEIGHT) / -np.minimum(dy, -1e-6))
    z = np.minimum(np.minimum(tx, ty), 40.0)
    return dx * z, dy * z, z, np.where(tx < ty, np.where(dx < 0, 1, 2), np.where(dy > 0, 0, 3))


class Camera:
    def __init__(self, rng):
        self.x, self.y, self.z, self.kind = _rays()
        self.fog = np.clip(self.z / 26.0, 0, 1)[..., None]
        self.noise = rng.normal(0, 3.2, (6, H, W, 1)).astype(np.float32)
        self.n = 0
        self.shade = (1.0 / (1.0 + 0.045 * self.z))[..., None].astype(np.float32)
        u, v = np.meshgrid(np.linspace(-1, 1, W), np.linspace(-1, 1, H))
        self.vignette = (1 - 0.20 * (u * u + v * v))[..., None].astype(np.float32)

    def render(self, t, travel):
        s = self.z + travel
        img = np.empty((H, W, 3), np.float32)
        floor, left, right, ceil = (self.kind == k for k in range(4))
        tile = ((np.floor(s / 0.9) + np.floor((self.x + 0.45) / 0.9)) % 2).astype(np.float32)
        img[floor] = np.array([150, 160, 158]) + tile[floor][:, None] * 14
        lines = floor & (np.abs(np.abs(self.x) - 1.35) < 0.05)
        img[lines] = (58, 118, 140)
        height = CAM_HEIGHT - self.y
        for side, phase in ((left, 0.0), (right, 2.6)):
            k = np.mod(s + phase, 5.2)
            door = (k < 1.15) & (height < 2.1)
            frame = (k < 1.25) & (height < 2.2) & ~door
            img[side] = (206, 208, 198)
            img[side & (height < 1.0)] = (140, 168, 160)
            img[side & (np.abs(height - 1.0) < 0.06)] = (104, 92, 78)
            img[side & frame] = (108, 112, 108)
            img[side & door] = (172, 142, 106)
            img[side & door & (k > 0.35) & (k < 0.8) & (height > 1.3) & (height < 1.85)] = (92, 116, 124)
            img[side & (height < 0.12)] = (84, 92, 90)
        img[ceil] = (186, 190, 186)
        img[ceil & (np.mod(s, 2.4) < 1.2) & (np.abs(self.x) < 0.42)] = (262, 264, 255)
        img = img * self.shade * (1 - self.fog) + np.array([196, 204, 202]) * self.fog
        self._person(img, t)
        self.n += 1
        noise = np.roll(self.noise[self.n % 6], (self.n * 37) % W, axis=1)
        return np.clip(img * self.vignette + noise, 0, 255).astype(np.uint8)

    def _person(self, img, t):
        x, z, vx = World.person(t)
        ppm = F / z
        u0, foot = CX + x * ppm, CY + CAM_HEIGHT * ppm
        half = int(0.62 * ppm)
        a, b = max(0, int(u0) - half), min(W, int(u0) + half)
        c, d = max(0, int(foot - 1.85 * ppm)), min(H, int(foot + 0.12 * ppm))
        if a >= b or c >= d:
            return
        u, v = np.meshgrid(np.arange(a, b), np.arange(c, d))
        px, py = (u - u0) / ppm, (foot - v) / ppm
        view = img[c:d, a:b]
        shadow = np.exp(-((px / 0.34) ** 2 + (py / 0.07) ** 2))
        view *= (1 - 0.45 * shadow)[..., None]
        facing = 1.0 if vx >= 0 else -1.0
        stride = min(1.0, abs(vx) / 0.8)
        swing = 0.36 * stride * math.sin(t * 2 * math.pi * 0.95)

        def capsule(x0, y0, x1, y1, r0, r1, colour):
            ex, ey = x1 - x0, y1 - y0
            h = np.clip(((px - x0) * ex + (py - y0) * ey) / (ex * ex + ey * ey), 0, 1)
            dist = np.hypot(px - x0 - h * ex, py - y0 - h * ey) - (r0 + (r1 - r0) * h)
            cover = np.clip(0.5 - dist * ppm, 0, 1)[..., None]
            light = 1.0 - 0.22 * np.clip((px - x0) * 6, -1, 1)[..., None]
            view[:] = view * (1 - cover) + np.array(colour) * light * cover

        def limb(hip, angle, bend, a_len, b_len, r, col, end):
            kx, ky = hip[0] + a_len * math.sin(angle), hip[1] - a_len * math.cos(angle)
            fx, fy = kx + b_len * math.sin(bend), ky - b_len * math.cos(bend)
            capsule(*hip, kx, ky, r, r * 0.8, col)
            capsule(kx, ky, fx, fy, r * 0.8, r * 0.6, col)
            capsule(fx, fy, fx + end[0] * facing, fy, end[1], end[1] * 0.8, end[2])

        skin, scrubs, dark, shoe = (176, 128, 100), (30, 96, 112), (22, 72, 86), (226, 228, 226)
        limb((0, 1.38), -swing * 0.9, -swing * 0.9 + 0.35 * facing, 0.28, 0.25, 0.048, dark, (0.02, 0.04, skin))
        for sgn, col in ((-1, dark), (1, scrubs)):
            ang = sgn * swing
            limb((0, 0.90), ang, ang - facing * 0.45 * max(0.0, -sgn * swing * facing), 0.42, 0.42, 0.082, col, (0.14, 0.045, shoe))
        capsule(0, 0.95, 0, 1.36, 0.145, 0.165, scrubs)
        capsule(0, 1.42, 0.01 * facing, 1.52, 0.05, 0.05, skin)
        capsule(0.015 * facing, 1.60, 0.015 * facing, 1.64, 0.092, 0.098, skin)
        capsule(-0.02 * facing, 1.66, 0.0, 1.69, 0.095, 0.085, (46, 36, 32))
        limb((0, 1.38), swing * 0.9, swing * 0.9 + 0.35 * facing, 0.28, 0.25, 0.052, (36, 108, 124), (0.02, 0.042, skin))


class Lidar:
    """A 32-ring scan of the corridor and the person, x y z intensity per point in the camera frame."""

    def __init__(self, rng):
        self.rng = rng
        az = np.linspace(-math.pi, math.pi, 900, endpoint=False, dtype=np.float32)
        el = np.radians(np.linspace(-22, 12, 32, dtype=np.float32))
        a, e = (g.ravel() for g in np.meshgrid(az, el))
        self.dir = np.stack([np.sin(a) * np.cos(e), -np.sin(e), np.cos(a) * np.cos(e)], 1).astype(np.float32)
        with np.errstate(divide="ignore"):
            side = HALF_WIDTH / np.abs(self.dir[:, 0])
            vert = np.where(self.dir[:, 1] > 0, CAM_HEIGHT / self.dir[:, 1], (CEILING - CAM_HEIGHT) / np.maximum(-self.dir[:, 1], 1e-6))
        self.range = np.minimum(np.minimum(side, vert), 30.0).astype(np.float32)

    def scan(self, t):
        x, z, _ = World.person(t)
        d = self.dir
        den = d[:, 0] ** 2 + d[:, 2] ** 2
        along = (d[:, 0] * x + d[:, 2] * z) / den
        miss = np.hypot(d[:, 0] * along - x, d[:, 2] * along - z)
        hit = (along > 0) & (miss < 0.2) & (d[:, 1] * along < CAM_HEIGHT) & (d[:, 1] * along > CAM_HEIGHT - PERSON_HEIGHT)
        r = np.where(hit, along - 0.15, self.range) + self.rng.normal(0, 0.012, len(d))
        out = np.empty((len(d), 4), np.float32)
        out[:, :3] = d * r[:, None]
        out[:, 3] = np.where(hit, 80, 30)
        return out
