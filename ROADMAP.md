# Roadmap

What the library does not do yet, and directions it could take. Nothing here is a commitment.

## Not built

- Service and action servers in the browser. Clients exist; a page cannot yet answer a service or
  serve an action.
- DepthCloud, and the `sensor_msgs/PointCloud` display (PointCloud2 is drawn).
- Video codecs (H.264 image streams).
- Nav2: the Route Tool keeps a node's coordinates as the GeoJSON file writes them, in the frame it names; nav2_route's loader
  transforms nodes of another frame into `map` through TF. FollowGPSWaypoints is not bundled (it uses geographic_msgs).

## Future transports

All sit behind the `Transport` interface (`src/zenoh/transport.ts`) and would be compared with the
WebSocket client by the transport scenarios in `bench/` before adoption.

- A Foxglove WebSocket protocol adapter, for setups that already run foxglove_bridge.
- A zenoh-ts backend.
- WebTransport (QUIC over HTTP/3): independent streams without head-of-line blocking, and datagrams
  for best-effort topics. Browsers cannot open raw QUIC and Zenoh 1.10 has no WebTransport link, so
  this needs an upstream Zenoh link or a gateway process. It would be benchmarked against WebSocket,
  including on a lossy link.

## Large messages over a browser link

rmw_zenoh sends latched replies and KEEP_LAST publications with congestion control "drop". A router that
cannot push a fragmented sample to a browser's WebSocket within its fragment deadline
(`max_wait_before_drop_fragments`, 50 ms by default) discards the rest of the sample and tells the
receiver nothing. A browser takes data at a limited rate, so a sample of about 12 MB or more, such as a
large latched map, may be lost this way. The client detects an abandoned reassembly and reconnects
(see "Payload alignment" in [docs/architecture.md](docs/architecture.md)), but cannot recover the sample.

Possible fixes are upstream, in rmw_zenoh (send these samples with blocking congestion control, or
make it configurable per topic) and in zenoh-c (expose the fragment deadline or a per-link
setting). The library keeps to rmw_zenoh's default configuration, so a fix reaches users when it is released
upstream.
