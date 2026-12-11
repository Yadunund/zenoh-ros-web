// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_sensors()
{
  sensor_msgs::msg::JointState js;
  js.header = header("");
  js.name = {"shoulder_pan_joint", "elbow", "w", "wrist_3_joint_x"};
  js.position = {0.1, 0.2, 0.3, 0.4};
  js.velocity = {1.0, 2.0};
  js.effort = {};
  add("joint_state", js);

  sensor_msgs::msg::Imu imu;
  imu.header = header("imu_link");
  imu.orientation.w = 1.0;
  imu.angular_velocity.z = 0.125;
  imu.linear_acceleration.z = 9.80665;
  for (int i = 0; i < 9; ++i) {
    imu.orientation_covariance[i] = i;
    imu.angular_velocity_covariance[i] = 0.5 * i;
    imu.linear_acceleration_covariance[i] = -1.0 * i;
  }
  add("imu", imu);

  sensor_msgs::msg::LaserScan ls;
  ls.header = header("laser");
  ls.angle_min = -1.5707964f;
  ls.angle_max = 1.5707964f;
  ls.angle_increment = 0.0087266462f;
  ls.time_increment = 0.0001f;
  ls.scan_time = 0.05f;
  ls.range_min = 0.1f;
  ls.range_max = 30.0f;
  for (int i = 0; i < 360; ++i) {
    ls.ranges.push_back(i % 50 == 0 ? kInf : (i % 77 == 0 ? kNaN : 1.0f + 0.01f * i));
    ls.intensities.push_back(static_cast<float>(i % 255));
  }
  add("laser_scan", ls);

  sensor_msgs::msg::PointCloud2 pc;
  pc.header = header("lidar");
  pc.height = 1;
  pc.width = 1024;
  const char * names[4] = {"x", "y", "z", "intensity"};
  for (int i = 0; i < 4; ++i) {
    sensor_msgs::msg::PointField f;
    f.name = names[i];
    f.offset = 4 * i;
    f.datatype = sensor_msgs::msg::PointField::FLOAT32;
    f.count = 1;
    pc.fields.push_back(f);
  }
  pc.is_bigendian = false;
  pc.point_step = 16;
  pc.row_step = 16 * pc.width;
  pc.is_dense = true;
  pc.data.resize(pc.row_step);
  {
    Rng rng(7);
    for (uint32_t i = 0; i < pc.width; ++i) {
      float v[4] = {static_cast<float>(rng.unit() * 20 - 10), static_cast<float>(rng.unit() * 20 - 10),
        static_cast<float>(rng.unit() * 3), static_cast<float>(rng.unit() * 255)};
      std::memcpy(&pc.data[i * 16], v, 16);
    }
  }
  add("point_cloud2", pc);

  sensor_msgs::msg::Image img;
  img.header = header("camera");
  img.height = 120;
  img.width = 160;
  img.encoding = "rgb8";
  img.is_bigendian = false;
  img.step = 160 * 3;
  img.data.resize(img.step * img.height);
  {
    Rng rng(11);
    for (auto & b : img.data) {b = static_cast<uint8_t>(rng.next() >> 24);}
  }
  add("image", img);

  sensor_msgs::msg::CompressedImage ci;
  ci.header = header("camera");
  ci.format = "jpeg";
  {
    Rng rng(13);
    ci.data.resize(2001);
    for (auto & b : ci.data) {b = static_cast<uint8_t>(rng.next() >> 24);}
  }
  add("compressed_image", ci);

  sensor_msgs::msg::CameraInfo cam;
  cam.header = header("camera");
  cam.height = 480;
  cam.width = 640;
  cam.distortion_model = "plumb_bob";
  cam.d = {0.1, -0.05, 0.001, 0.002, 0.0};
  cam.k = {525.0, 0, 319.5, 0, 525.0, 239.5, 0, 0, 1};
  cam.r = {1, 0, 0, 0, 1, 0, 0, 0, 1};
  cam.p = {525.0, 0, 319.5, 0, 0, 525.0, 239.5, 0, 0, 0, 1, 0};
  cam.binning_x = 1;
  cam.binning_y = 2;
  cam.roi.x_offset = 10;
  cam.roi.y_offset = 20;
  cam.roi.height = 100;
  cam.roi.width = 200;
  cam.roi.do_rectify = true;
  add("camera_info", cam);

  sensor_msgs::msg::Range rg;
  rg.header = header("sonar");
  rg.radiation_type = sensor_msgs::msg::Range::ULTRASOUND;
  rg.field_of_view = 0.26f;
  rg.min_range = 0.02f;
  rg.max_range = 4.0f;
  rg.range = 1.234f;
  add("range", rg);

  sensor_msgs::msg::Temperature temp;
  temp.header = header("thermo");
  temp.temperature = 36.6;
  temp.variance = 0.01;
  add("temperature", temp);
  sensor_msgs::msg::Illuminance ill;
  ill.header = header("lux");
  ill.illuminance = 500.5;
  ill.variance = 1.0;
  add("illuminance", ill);
  sensor_msgs::msg::FluidPressure fp;
  fp.header = header("baro");
  fp.fluid_pressure = 101325.0;
  fp.variance = 2.0;
  add("fluid_pressure", fp);
  sensor_msgs::msg::RelativeHumidity rh;
  rh.header = header("hygro");
  rh.relative_humidity = 0.55;
  rh.variance = 0.001;
  add("relative_humidity", rh);

  sensor_msgs::msg::NavSatFix nsf;
  nsf.header = header("gps");
  nsf.status.status = 0;
  nsf.status.service = 1;
  nsf.latitude = 48.8583701;
  nsf.longitude = 2.2944813;
  nsf.altitude = 35.0;
  for (int i = 0; i < 9; ++i) {nsf.position_covariance[i] = (i % 4 == 0) ? 1.5 : 0.0;}
  nsf.position_covariance_type = 2;
  add("nav_sat_fix", nsf);

  sensor_msgs::msg::PointCloud old;
  old.header = header("cloud");
  for (int i = 0; i < 3; ++i) {
    geometry_msgs::msg::Point32 p;
    p.x = i;
    p.y = 2 * i;
    p.z = 3 * i;
    old.points.push_back(p);
  }
  sensor_msgs::msg::ChannelFloat32 ch;
  ch.name = "intensity";
  ch.values = {0.5f, 1.5f, 2.5f};
  old.channels.push_back(ch);
  sensor_msgs::msg::ChannelFloat32 ch2;
  ch2.name = "r";
  old.channels.push_back(ch2);
  add("point_cloud_v1", old);
}

}  // namespace fixture
