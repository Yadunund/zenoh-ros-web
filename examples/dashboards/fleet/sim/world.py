# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""The warehouse: racks, one-way aisles, stations, the occupancy grid and an A* planner on a 0.5 m lattice."""
import heapq
import math
import numpy as np

W, H = 48.0, 24.0
WALL = 0.4
RES = 0.1
STEP = 0.5
RACK_X = [(9.0, 22.5), (26.0, 39.5)]
RACK_Y = [(5.0, 6.5), (8.5, 10.0), (12.0, 13.5), (15.5, 17.0), (19.0, 20.5)]
RACKS = [(x0, y0, x1, y1) for x0, x1 in RACK_X for y0, y1 in RACK_Y]
PALLET = (1.0, 1.2)

# name: (x0, x1, centre y, direction of travel along x)
AISLES = {}
for block, (bx0, bx1) in zip("AB", RACK_X):
    for k, cy in enumerate((7.5, 11.0, 14.5, 18.0)):
        AISLES[f"{block}{k + 1}"] = (bx0, bx1, cy, 1 if k % 2 == 0 else -1)

# name: (x, y, yaw)
CHARGERS = {f"C{i + 1}": (x, 1.0, -math.pi / 2) for i, x in enumerate((13.0, 17.0, 31.0, 35.0))}
DOCKS = {f"D{i + 1}": (1.0, y, math.pi) for i, y in enumerate((7.5, 12.0, 16.5))}
PICKS = {f"P{i + 1}": (47.0, y, 0.0) for i, y in enumerate((6.0, 10.5, 15.0, 19.5))}
STATIONS = {**CHARGERS, **DOCKS, **PICKS}
SLOTS = {}
for _a, (_x0, _x1, _cy, _d) in AISLES.items():
    for _k in range(5):
        SLOTS[f"{_a}-{_k + 1}"] = (_x0 + 1.5 + 2.5 * _k, _cy, 0.0 if _d > 0 else math.pi)


def aisle_at(x, y, margin=0.0):
    for name, (x0, x1, cy, _) in AISLES.items():
        if x0 - margin <= x <= x1 + margin and abs(y - cy) < 1.0:
            return name
    return None


def clear(x, y, r):
    if x < WALL + r or y < WALL + r or x > W - WALL - r or y > H - WALL - r:
        return False
    for x0, y0, x1, y1 in RACKS:
        if x0 - r < x < x1 + r and y0 - r < y < y1 + r:
            return False
    return True


def lane(x, y):
    """The direction of travel at a point: one-way aisles, right-hand traffic elsewhere."""
    a = aisle_at(x, y)
    if a:
        return (AISLES[a][3], 0)
    if y < 5 and 4 < x < 44:
        return (1, 0) if y < 2.9 else (-1, 0)
    if y > 20.4 and 4 < x < 44:
        return (1, 0) if y < 21.9 else (-1, 0)
    if x < 9:
        return (0, -1) if x < 5.2 else (0, 1)
    if x > 39.5:
        return (0, 1) if x > 43 else (0, -1)
    return (0, -1) if x < 24.2 else (0, 1)


NX, NY = int(W / STEP) + 1, int(H / STEP) + 1
FREE = np.zeros((NX, NY), bool)
LANE = np.zeros((NX, NY, 2))
AISLE = np.empty((NX, NY), object)
for _i in range(NX):
    for _j in range(NY):
        FREE[_i, _j] = clear(_i * STEP, _j * STEP, 0.55)
        LANE[_i, _j] = lane(_i * STEP, _j * STEP)
        AISLE[_i, _j] = aisle_at(_i * STEP, _j * STEP)
MOVES = [(dx, dy, math.hypot(dx, dy)) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if dx or dy]


def nearest_node(x, y):
    i0, j0 = round(x / STEP), round(y / STEP)
    best, bd = None, 9.0
    for i in range(max(0, i0 - 3), min(NX, i0 + 4)):
        for j in range(max(0, j0 - 3), min(NY, j0 + 4)):
            d = math.hypot(i * STEP - x, j * STEP - y)
            if FREE[i, j] and d < bd:
                best, bd = (i, j), d
    return best


def plan(start, goal, pallets=(), busy=(), any_way=False):
    """A path of (x, y) points every 0.25 m, or None. `busy` aisles cost extra; `any_way` allows driving against an aisle."""
    s, g = nearest_node(*start), nearest_node(*goal)
    if s is None or g is None:
        return None
    shut = set()
    for px, py in pallets:
        for i in range(int((px - 1.3) / STEP), int((px + 1.3) / STEP) + 2):
            for j in range(int((py - 1.3) / STEP), int((py + 1.3) / STEP) + 2):
                if abs(i * STEP - px) < 1.15 and abs(j * STEP - py) < 1.2:
                    shut.add((i, j))
    shut.discard(s)
    if g in shut:
        return None
    cost, prev, heap, done = {s: 0.0}, {}, [(0.0, s)], set()
    while heap:
        _, n = heapq.heappop(heap)
        if n == g:
            break
        if n in done:
            continue
        done.add(n)
        for dx, dy, d in MOVES:
            m = (n[0] + dx, n[1] + dy)
            if not (0 <= m[0] < NX and 0 <= m[1] < NY) or not FREE[m] or m in shut:
                continue
            lx, ly = LANE[m]
            along = (dx * lx + dy * ly) / d
            a = AISLE[m]
            c = d
            if a:
                if along < -0.1:
                    if not any_way:
                        continue
                    c += 2 * d
                if a in busy and AISLE[n] != a:
                    c += 14
            else:
                c += 0.9 * d * (1 - along)
            nc = cost[n] + c
            if nc < cost.get(m, 1e9):
                cost[m], prev[m] = nc, n
                heapq.heappush(heap, (nc + math.hypot(m[0] - g[0], m[1] - g[1]), m))
    if g not in prev and g != s:
        return None
    nodes = [g]
    while nodes[-1] != s:
        nodes.append(prev[nodes[-1]])
    pts = np.array([start] + [(i * STEP, j * STEP) for i, j in nodes[::-1]][1:] + [goal], float)
    return smooth(pts)


def smooth(pts):
    seg = np.hypot(*np.diff(pts, axis=0).T)
    keep = np.r_[True, seg > 1e-6]
    pts = pts[keep]
    if len(pts) < 2:
        return np.vstack([pts, pts])
    dist = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    s = np.linspace(0, dist[-1], max(2, int(dist[-1] / 0.25) + 1))
    out = np.c_[np.interp(s, dist, pts[:, 0]), np.interp(s, dist, pts[:, 1])]
    for _ in range(3):
        if len(out) > 4:
            mid = (out[:-2] + out[1:-1] + out[2:]) / 3
            out = np.vstack([out[:1], mid, out[-1:]])
    return out


def occupancy():
    """int8 cells, row major from the lower left: 0 free, 100 rack or wall."""
    nx, ny = int(W / RES), int(H / RES)
    g = np.zeros((ny, nx), np.int8)
    w = int(round(WALL / RES))
    g[:w], g[-w:], g[:, :w], g[:, -w:] = 100, 100, 100, 100
    for x0, y0, x1, y1 in RACKS:
        g[round(y0 / RES):round(y1 / RES), round(x0 / RES):round(x1 / RES)] = 100
    return g


GRID = occupancy()


def scan(pose, others, pallets, rng, beams=360, rmax=12.0):
    """Ranges of a planar lidar at `pose` against the racks, pallets and the other robots, with 1.5 cm noise and dropouts."""
    x, y, yaw = pose
    ang = yaw + np.linspace(-math.pi, math.pi, beams, endpoint=False)
    r = np.arange(0.4, rmax, 0.05)
    px, py = x + np.outer(np.cos(ang), r), y + np.outer(np.sin(ang), r)
    gx, gy = (px / RES).astype(int).clip(0, GRID.shape[1] - 1), (py / RES).astype(int).clip(0, GRID.shape[0] - 1)
    hit = GRID[gy, gx] > 50
    for bx, by in pallets:
        hit |= (np.abs(px - bx) < PALLET[0] / 2) & (np.abs(py - by) < PALLET[1] / 2)
    for ox, oy in others:
        hit |= (px - ox) ** 2 + (py - oy) ** 2 < 0.2
    out = np.where(hit.any(1), r[hit.argmax(1)], np.inf)
    out = out + rng.normal(0, 0.015, beams)
    out[rng.random(beams) < 0.01] = np.inf
    return out.astype(np.float32)
