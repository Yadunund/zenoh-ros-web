// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The draco point-cloud decoder's entry points for the point-cloud display's WebAssembly module.
// `zrw_draco_decode` decodes a buffer into one point cloud that the module holds; each attribute is
// then written straight into an interleaved PointCloud2 buffer at its field's offset, as
// point_cloud_transport's draco subscriber does (attribute i belongs to field i).

#include <cstdint>
#include <cstring>
#include <memory>

#include "draco/compression/decode.h"
#include "draco/point_cloud/point_cloud.h"

namespace
{
std::unique_ptr<draco::PointCloud> cloud;
}

extern "C" {

// Decodes `size` bytes at `data`. Returns the number of points, or -1 when the data is not a draco point cloud.
int32_t zrw_draco_decode(const char * data, uint32_t size)
{
  cloud.reset();
  draco::DecoderBuffer buffer;
  buffer.Init(data, size);
  draco::Decoder decoder;
  auto result = decoder.DecodePointCloudFromBuffer(&buffer);
  if (!result.ok()) {return -1;}
  cloud = std::move(result).value();
  return static_cast<int32_t>(cloud->num_points());
}

// The number of attributes of the decoded cloud.
int32_t zrw_draco_num_attributes()
{
  return cloud ? cloud->num_attributes() : 0;
}

// Bytes of one value of attribute `i` (its components times the size of its data type); 0 for no such attribute.
int32_t zrw_draco_attribute_bytes(int32_t i)
{
  if (!cloud || i < 0 || i >= cloud->num_attributes()) {return 0;}
  const draco::PointAttribute * a = cloud->attribute(i);
  return static_cast<int32_t>(a->num_components() * draco::DataTypeLength(a->data_type()));
}

// Writes attribute `i` of every point into `out` at `offset` bytes from the start of each point,
// points `stride` bytes apart. Returns 0, or -1 for no such attribute or one wider than the stride.
int32_t zrw_draco_write(int32_t i, uint8_t * out, uint32_t stride, uint32_t offset)
{
  if (!cloud || i < 0 || i >= cloud->num_attributes()) {return -1;}
  const draco::PointAttribute * a = cloud->attribute(i);
  const uint32_t bytes = a->num_components() * draco::DataTypeLength(a->data_type());
  if (bytes == 0 || offset + bytes > stride) {return -1;}
  const uint32_t n = cloud->num_points();
  const uint8_t * src = a->GetAddress(draco::AttributeValueIndex(0));
  const int64_t src_stride = a->byte_stride();
  if (a->is_mapping_identity()) {
    for (uint32_t p = 0; p < n; ++p) {std::memcpy(out + static_cast<size_t>(p) * stride + offset, src + p * src_stride, bytes);}
  } else {
    for (uint32_t p = 0; p < n; ++p) {
      const auto v = a->mapped_index(draco::PointIndex(p));
      std::memcpy(out + static_cast<size_t>(p) * stride + offset, src + static_cast<int64_t>(v.value()) * src_stride, bytes);
    }
  }
  return 0;
}

// Frees the decoded cloud.
void zrw_draco_release()
{
  cloud.reset();
}

}  // extern "C"
