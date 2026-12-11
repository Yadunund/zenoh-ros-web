# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""Writes the Rerun blueprints the benchmark's rerun arm sends to the viewer.

paint.rbl shows only the image, so the centre of the viewport is the image. soak.rbl shows the
image, the joint series and the point cloud together.
"""
import sys
from pathlib import Path

import rerun.blueprint as rrb

APPLICATION_ID = "bench"


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    paint = rrb.Blueprint(rrb.Spatial2DView(origin="/image", name="image"), collapse_panels=True)
    paint.save(APPLICATION_ID, str(out / "paint.rbl"))
    soak = rrb.Blueprint(
        rrb.Horizontal(
            rrb.Spatial2DView(origin="/image", name="image"),
            rrb.TimeSeriesView(origin="/joints", name="joints"),
            rrb.Spatial3DView(origin="/world", name="pointcloud"),
        ),
        collapse_panels=True,
    )
    soak.save(APPLICATION_ID, str(out / "soak.rbl"))


if __name__ == "__main__":
    main()
