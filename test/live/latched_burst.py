# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
"""Publishes `count` latched strings of `size` bytes on `topic`, each starting with its index, and keeps them.

The last one follows the others after `pause` seconds (default 0)."""

import sys
import time

import rclpy
from rclpy.qos import DurabilityPolicy, QoSProfile
from std_msgs.msg import String

topic, count, size = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
pause = float(sys.argv[4]) if len(sys.argv) > 4 else 0.0
rclpy.init()
node = rclpy.create_node("latched_burst")
publisher = node.create_publisher(String, topic, QoSProfile(depth=count, durability=DurabilityPolicy.TRANSIENT_LOCAL))
time.sleep(pause)  # the subscriber discovers the publisher
for i in range(count):
    if i == count - 1:
        time.sleep(pause)
    publisher.publish(String(data=str(i).ljust(size)))
print("latched_burst ready", flush=True)
rclpy.spin(node)
