// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// JPEG and PNG encoding of RGB pixels into memory, for publishers of sensor_msgs/CompressedImage.

#pragma once

#include <csetjmp>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <vector>

#include <jpeglib.h>
#include <png.h>

namespace image_codec
{

// Encodes tightly packed rgb8 rows as a baseline JPEG.
inline std::vector<uint8_t> jpeg(const std::vector<uint8_t> & rgb, uint32_t width, uint32_t height, int quality = 85)
{
  jpeg_compress_struct cinfo;
  jpeg_error_mgr jerr;
  cinfo.err = jpeg_std_error(&jerr);
  jpeg_create_compress(&cinfo);
  unsigned char * buffer = nullptr;
  unsigned long size = 0;  // NOLINT
  jpeg_mem_dest(&cinfo, &buffer, &size);
  cinfo.image_width = width;
  cinfo.image_height = height;
  cinfo.input_components = 3;
  cinfo.in_color_space = JCS_RGB;
  jpeg_set_defaults(&cinfo);
  jpeg_set_quality(&cinfo, quality, TRUE);
  jpeg_start_compress(&cinfo, TRUE);
  while (cinfo.next_scanline < cinfo.image_height) {
    JSAMPROW row = const_cast<JSAMPROW>(&rgb[static_cast<size_t>(cinfo.next_scanline) * width * 3]);
    jpeg_write_scanlines(&cinfo, &row, 1);
  }
  jpeg_finish_compress(&cinfo);
  std::vector<uint8_t> out(buffer, buffer + size);
  jpeg_destroy_compress(&cinfo);
  std::free(buffer);
  return out;
}

// Encodes tightly packed rgb8 rows as a PNG.
inline std::vector<uint8_t> png(const std::vector<uint8_t> & rgb, uint32_t width, uint32_t height)
{
  std::vector<uint8_t> out;
  png_structp p = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
  png_infop info = png_create_info_struct(p);
  png_set_write_fn(
    p, &out, [](png_structp s, png_bytep data, png_size_t n) {
      auto * v = static_cast<std::vector<uint8_t> *>(png_get_io_ptr(s));
      v->insert(v->end(), data, data + n);
    }, [](png_structp) {});
  png_set_IHDR(p, info, width, height, 8, PNG_COLOR_TYPE_RGB, PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
  png_write_info(p, info);
  for (uint32_t y = 0; y < height; ++y) {
    png_write_row(p, const_cast<png_bytep>(&rgb[static_cast<size_t>(y) * width * 3]));
  }
  png_write_end(p, info);
  png_destroy_write_struct(&p, &info);
  return out;
}

// Encodes 16-bit greyscale samples (host byte order, tightly packed rows) as a PNG, as image_transport's png plugin does.
inline std::vector<uint8_t> png16(const std::vector<uint8_t> & samples, uint32_t width, uint32_t height)
{
  std::vector<uint8_t> out;
  png_structp p = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
  png_infop info = png_create_info_struct(p);
  png_set_write_fn(
    p, &out, [](png_structp s, png_bytep data, png_size_t n) {
      auto * v = static_cast<std::vector<uint8_t> *>(png_get_io_ptr(s));
      v->insert(v->end(), data, data + n);
    }, [](png_structp) {});
  png_set_IHDR(p, info, width, height, 16, PNG_COLOR_TYPE_GRAY, PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
  png_write_info(p, info);
  png_set_swap(p);
  for (uint32_t y = 0; y < height; ++y) {
    png_write_row(p, const_cast<png_bytep>(&samples[static_cast<size_t>(y) * width * 2]));
  }
  png_write_end(p, info);
  png_destroy_write_struct(&p, &info);
  return out;
}

}  // namespace image_codec
