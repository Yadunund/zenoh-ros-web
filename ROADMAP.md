# Roadmap

What the library does not do yet, and directions it could take. Nothing here is a commitment.

## Not built

- The package on npm. It installs from GitHub (`npm install github:Yadunund/zenoh-ros-web`) and builds itself.
- Service and action servers in the browser. Clients exist; a page cannot yet answer a service or
  serve an action.
- Video codecs (H.264 image streams).
- Nav2: the Route Tool keeps a node's coordinates as the GeoJSON file writes them, in the frame it names; nav2_route's loader
  transforms nodes of another frame into `map` through TF. FollowGPSWaypoints is not bundled (it uses geographic_msgs).

## Large messages over a browser link

rmw_zenoh sends latched replies and KEEP_LAST publications with congestion control "drop". A router that
cannot push a fragmented sample to a browser's WebSocket within its fragment deadline
(`max_wait_before_drop_fragments`, 50 ms by default) discards the rest of the sample and tells the
receiver nothing. A browser takes data at a limited rate, so a sample of about 12 MB or more, such as a
large latched map, may be lost this way. A latched sample is asked for again, and a loss that remains is
reported through the context's `onError`; a live one is gone unless its publisher is latched and publishes again.

Possible fixes are upstream, in rmw_zenoh (send these samples with blocking congestion control, or
make it configurable per topic) and in zenoh-c (expose the fragment deadline or a per-link
setting). The library keeps to rmw_zenoh's default configuration, so a fix reaches users when it is released
upstream.
