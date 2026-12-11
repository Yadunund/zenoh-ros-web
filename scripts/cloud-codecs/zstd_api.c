// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The zstd decoder's entry points for the point-cloud display's WebAssembly module: one reused
// decompression context, and the frame's content size.

#include <stddef.h>
#include <stdint.h>

#define ZSTD_STATIC_LINKING_ONLY
#include "zstd.h"

static ZSTD_DCtx * context = NULL;

// Decompresses `size` bytes at `src` into `dst` (`capacity` bytes). Returns the decompressed size, or -1 on an error.
int64_t zrw_zstd_decompress(void * dst, size_t capacity, const void * src, size_t size)
{
  if (!context) {
    context = ZSTD_createDCtx();
    if (!context) {return -1;}
  }
  const size_t n = ZSTD_decompressDCtx(context, dst, capacity, src, size);
  return ZSTD_isError(n) ? -1 : (int64_t)n;
}

// The decompressed size the frame header at `src` records: -1 when it records none, -2 when it is not a zstd frame.
int64_t zrw_zstd_content_size(const void * src, size_t size)
{
  const unsigned long long n = ZSTD_getFrameContentSize(src, size);
  if (n == ZSTD_CONTENTSIZE_UNKNOWN) {return -1;}
  if (n == ZSTD_CONTENTSIZE_ERROR) {return -2;}
  return (int64_t)n;
}
