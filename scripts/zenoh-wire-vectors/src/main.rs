// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Prints wire-format vectors as JSON, produced by the reference codec of Zenoh 1.10.1
// (zenoh-codec). The TypeScript tests in test/zenoh/ read the output stored in
// test/zenoh/fixtures/zenoh-wire-vectors.json. The messages built here mirror the constants in
// those tests.

use std::time::Duration;

use serde_json::{json, Map, Value};
use zenoh_buffers::{writer::HasWriter, ZBuf, ZSlice};
use zenoh_codec::{WCodec, Zenoh080};
use zenoh_protocol::{
    core::{Encoding, Reliability, Resolution, WhatAmI, WireExpr, ZenohIdProto},
    network::{
        declare::{
            self, common, keyexpr::DeclareKeyExpr, subscriber::DeclareSubscriber,
            token::{DeclareToken, UndeclareToken}, Declare, DeclareBody, DeclareFinal,
        },
        interest::{Interest, InterestMode, InterestOptions},
        push::Push,
        request::{ext as rext, Request},
        response::{Response, ResponseFinal},
        Mapping, NetworkBody, NetworkMessage,
    },
    transport::{
        close::Close,
        fragment::{ext as fext, Fragment},
        frame::Frame,
        init::{ext as iext, InitAck, InitSyn},
        keepalive::KeepAlive,
        open::{OpenAck, OpenSyn},
        TransportMessage,
    },
    zenoh::{
        del::Del,
        err::Err as ErrBody,
        put::Put,
        query::{ext as qext, ConsolidationMode, Query},
        reply::Reply,
        PushBody, RequestBody, ResponseBody,
    },
};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn zid() -> ZenohIdProto {
    let bytes: [u8; 16] = core::array::from_fn(|i| i as u8 + 1);
    ZenohIdProto::try_from(bytes).unwrap()
}

fn zbuf(b: &[u8]) -> ZBuf {
    ZBuf::from(b.to_vec())
}

fn we(suffix: &str) -> WireExpr<'static> {
    WireExpr { scope: 0, suffix: suffix.to_string().into(), mapping: Mapping::Receiver }
}

fn net(body: NetworkBody) -> NetworkMessage {
    NetworkMessage { body, reliability: Reliability::Reliable }
}

fn declare(interest_id: Option<u32>, body: DeclareBody) -> NetworkMessage {
    net(NetworkBody::Declare(Declare {
        interest_id,
        ext_qos: declare::ext::QoSType::DEFAULT,
        ext_tstamp: None,
        ext_nodeid: declare::ext::NodeIdType::DEFAULT,
        body,
    }))
}

fn push(wire_expr: WireExpr<'static>, payload: PushBody) -> NetworkMessage {
    net(NetworkBody::Push(Push {
        wire_expr,
        ext_qos: zenoh_protocol::network::push::ext::QoSType::DEFAULT,
        ext_tstamp: None,
        ext_nodeid: zenoh_protocol::network::push::ext::NodeIdType::DEFAULT,
        ext_ts_stack: None,
        payload,
    }))
}

fn frame(sn: u32, payload: Vec<NetworkMessage>) -> TransportMessage {
    Frame {
        reliability: Reliability::Reliable,
        sn,
        ext_qos: zenoh_protocol::transport::frame::ext::QoSType::DEFAULT,
        payload,
    }
    .into()
}

fn encode_transport(m: &TransportMessage) -> String {
    let mut buf = vec![];
    let mut w = buf.writer();
    Zenoh080::new().write(&mut w, m).unwrap();
    hex(&buf)
}

fn encode_u64(v: u64) -> String {
    let mut buf = vec![];
    let mut w = buf.writer();
    Zenoh080::new().write(&mut w, v).unwrap();
    hex(&buf)
}

fn main() {
    let mut out = Map::new();

    // Variable-length integers.
    let ints: Vec<u64> = vec![
        0, 1, 127, 128, 255, 300, 16383, 16384, 2097151, 2097152, (1 << 28) - 1, 1 << 28, 1 << 35,
        (1 << 53) - 1, 1 << 56, (1 << 63) + 5, u64::MAX,
    ];
    out.insert(
        "vle".into(),
        Value::Array(ints.iter().map(|v| json!({ "value": v.to_string(), "hex": encode_u64(*v) })).collect()),
    );

    let t = |name: &str, m: TransportMessage, out: &mut Map<String, Value>| {
        out.insert(name.into(), Value::String(encode_transport(&m)));
    };

    let cookie = ZSlice::from(vec![0xaa, 0xbb, 0xcc]);
    let init_syn = |qos: bool| InitSyn {
        version: zenoh_protocol::VERSION,
        whatami: WhatAmI::Client,
        zid: zid(),
        resolution: Resolution::default(),
        batch_size: u16::MAX,
        ext_qos: qos.then(iext::QoS::new),
        ext_qos_link: None,
        ext_auth: None,
        ext_mlink: None,
        ext_lowlatency: None,
        ext_compression: None,
        ext_patch: iext::PatchType::CURRENT,
        ext_region_name: None,
    };
    t("init_syn_patch", init_syn(false).into(), &mut out);
    t("init_syn_qos_patch", init_syn(true).into(), &mut out);
    t(
        "init_ack_sized",
        InitAck {
            version: zenoh_protocol::VERSION,
            whatami: WhatAmI::Router,
            zid: zid(),
            resolution: Resolution::default(),
            batch_size: 8192,
            cookie: cookie.clone(),
            ext_qos: Some(iext::QoS::new()),
            ext_qos_link: None,
            ext_auth: None,
            ext_mlink: None,
            ext_lowlatency: None,
            ext_compression: None,
            ext_patch: iext::PatchType::CURRENT,
            ext_region_name: None,
        }
        .into(),
        &mut out,
    );
    t(
        "init_ack_default",
        InitAck {
            version: zenoh_protocol::VERSION,
            whatami: WhatAmI::Router,
            zid: zid(),
            resolution: Resolution::default(),
            batch_size: u16::MAX,
            cookie: cookie.clone(),
            ext_qos: None,
            ext_qos_link: None,
            ext_auth: None,
            ext_mlink: None,
            ext_lowlatency: None,
            ext_compression: None,
            ext_patch: iext::PatchType::NONE,
            ext_region_name: None,
        }
        .into(),
        &mut out,
    );
    let open_syn = |lease: Duration| OpenSyn {
        lease,
        initial_sn: 0x0abc_def1,
        cookie: cookie.clone(),
        ext_qos: None,
        ext_auth: None,
        ext_mlink: None,
        ext_lowlatency: None,
        ext_compression: None,
        ext_remote_bound: None,
    };
    t("open_syn_seconds", open_syn(Duration::from_secs(10)).into(), &mut out);
    t("open_syn_millis", open_syn(Duration::from_millis(1500)).into(), &mut out);
    t(
        "open_ack_seconds",
        OpenAck {
            lease: Duration::from_secs(60),
            initial_sn: 1234,
            ext_qos: None,
            ext_auth: None,
            ext_mlink: None,
            ext_lowlatency: None,
            ext_compression: None,
            ext_remote_bound: None,
        }
        .into(),
        &mut out,
    );
    t("keep_alive", KeepAlive.into(), &mut out);
    t("close_session", Close { reason: 2, session: true }.into(), &mut out);

    // Declarations.
    t(
        "frame_declare_subscriber",
        frame(5, vec![declare(None, DeclareBody::DeclareSubscriber(DeclareSubscriber { id: 3, wire_expr: we("0/bench/**") }))]),
        &mut out,
    );
    t(
        "frame_declare_token",
        frame(6, vec![declare(None, DeclareBody::DeclareToken(DeclareToken { id: 4, wire_expr: we("@ros2_lv/0/abc/0/1/NN/%/%/node") }))]),
        &mut out,
    );
    t(
        "frame_undeclare_token",
        frame(
            7,
            vec![declare(
                None,
                DeclareBody::UndeclareToken(UndeclareToken {
                    id: 4,
                    ext_wire_expr: common::ext::WireExprType { wire_expr: we("@ros2_lv/0/abc/0/1/NN/%/%/node") },
                }),
            )],
        ),
        &mut out,
    );
    t(
        "frame_declare_token_answer",
        frame(
            8,
            vec![
                declare(Some(7), DeclareBody::DeclareToken(DeclareToken { id: 9, wire_expr: we("@ros2_lv/0/peer/0/1/NN/%/%/other") })),
                declare(Some(7), DeclareBody::DeclareFinal(DeclareFinal)),
            ],
        ),
        &mut out,
    );
    t(
        "frame_declare_keyexpr",
        frame(9, vec![declare(None, DeclareBody::DeclareKeyExpr(DeclareKeyExpr { id: 12, wire_expr: we("0/bench/image") }))]),
        &mut out,
    );

    // Interests.
    let interest = |id: u32, mode: InterestMode, options: InterestOptions, wire_expr: Option<WireExpr<'static>>| {
        net(NetworkBody::Interest(Interest {
            id,
            mode,
            options,
            wire_expr,
            ext_qos: zenoh_protocol::network::interest::ext::QoSType::DEFAULT,
            ext_tstamp: None,
            ext_nodeid: zenoh_protocol::network::interest::ext::NodeIdType::DEFAULT,
        }))
    };
    t(
        "frame_interest_current_tokens",
        frame(10, vec![interest(7, InterestMode::Current, InterestOptions::TOKENS, Some(we("@ros2_lv/**")))]),
        &mut out,
    );
    t(
        "frame_interest_current_future_tokens",
        frame(11, vec![interest(8, InterestMode::CurrentFuture, InterestOptions::TOKENS, Some(we("@ros2_lv/0/**")))]),
        &mut out,
    );
    t("frame_interest_final", frame(12, vec![interest(8, InterestMode::Final, InterestOptions::empty(), None)]), &mut out);

    // Push.
    let ts = uhlc::Timestamp::new(uhlc::NTP64(0x0123_4567_89ab_cdef), uhlc::ID::try_from([9u8, 8, 7, 6]).unwrap());
    let attachment: Vec<u8> = (0u8..33).collect();
    let payload: Vec<u8> = vec![0, 1, 0, 0, 10, 20, 30, 40, 50];
    t(
        "frame_push_put_plain",
        frame(13, vec![push(we("0/bench/joint_states"), PushBody::Put(Put { payload: zbuf(&payload), ..Default::default() }))]),
        &mut out,
    );
    t(
        "frame_push_put_full",
        frame(
            14,
            vec![push(
                we("0/bench/joint_states"),
                PushBody::Put(Put {
                    timestamp: Some(ts),
                    encoding: Encoding { id: 5, schema: Some(ZSlice::from(b"cdr".to_vec())) },
                    ext_attachment: Some(zenoh_protocol::zenoh::put::ext::AttachmentType { buffer: zbuf(&attachment) }),
                    payload: zbuf(&payload),
                    ..Default::default()
                }),
            )],
        ),
        &mut out,
    );
    t(
        "frame_push_del",
        frame(
            15,
            vec![push(
                we("0/bench/gone"),
                PushBody::Del(Del {
                    timestamp: Some(ts),
                    ext_attachment: Some(zenoh_protocol::zenoh::del::ext::AttachmentType { buffer: zbuf(&attachment) }),
                    ..Default::default()
                }),
            )],
        ),
        &mut out,
    );
    t(
        "frame_push_scoped",
        frame(
            16,
            vec![push(
                WireExpr { scope: 12, suffix: "/_buf_cpu".to_string().into(), mapping: Mapping::Sender },
                PushBody::Put(Put { payload: zbuf(&payload), ..Default::default() }),
            )],
        ),
        &mut out,
    );
    t(
        "frame_two_messages",
        frame(
            17,
            vec![
                declare(None, DeclareBody::DeclareSubscriber(DeclareSubscriber { id: 1, wire_expr: we("a/b") })),
                push(we("a/b"), PushBody::Put(Put { payload: zbuf(&[1, 2, 3]), ..Default::default() })),
            ],
        ),
        &mut out,
    );

    // Queries.
    t(
        "frame_request_query",
        frame(
            18,
            vec![net(NetworkBody::Request(Request {
                id: 1,
                wire_expr: we("svc/add_two_ints"),
                ext_qos: zenoh_protocol::network::request::ext::QoSType::DEFAULT,
                ext_tstamp: None,
                ext_nodeid: zenoh_protocol::network::request::ext::NodeIdType::DEFAULT,
                ext_target: rext::QueryTarget::DEFAULT,
                ext_budget: None,
                ext_timeout: Some(Duration::from_millis(5000)),
                ext_ts_stack: None,
                payload: RequestBody::Query(Query {
                    consolidation: ConsolidationMode::Auto,
                    parameters: "a=b".to_string(),
                    ext_sinfo: None,
                    ext_body: Some(qext::QueryBodyType { encoding: Encoding { id: 3, schema: None }, payload: zbuf(&[7, 7, 7]) }),
                    ext_attachment: Some(qext::AttachmentType { buffer: zbuf(&attachment) }),
                    ..Default::default()
                }),
            }))],
        ),
        &mut out,
    );
    let response = |body: ResponseBody| {
        net(NetworkBody::Response(Response {
            rid: 1,
            wire_expr: we("svc/add_two_ints"),
            payload: body,
            ext_qos: zenoh_protocol::network::response::ext::QoSType::DEFAULT,
            ext_tstamp: None,
            ext_respid: None,
            ext_ts_stack: None,
        }))
    };
    t(
        "frame_response_reply_put",
        frame(
            19,
            vec![
                response(ResponseBody::Reply(Reply {
                    consolidation: ConsolidationMode::Auto,
                    ext_unknown: vec![],
                    payload: PushBody::Put(Put { payload: zbuf(&[4, 5, 6]), ..Default::default() }),
                })),
                net(NetworkBody::ResponseFinal(ResponseFinal {
                    rid: 1,
                    ext_qos: zenoh_protocol::network::response::ext::QoSType::DEFAULT,
                    ext_tstamp: None,
                })),
            ],
        ),
        &mut out,
    );
    t(
        "frame_response_err",
        frame(
            20,
            vec![response(ResponseBody::Err(ErrBody {
                encoding: Encoding { id: 2, schema: None },
                ext_sinfo: None,
                ext_unknown: vec![],
                payload: zbuf(b"nope"),
            }))],
        ),
        &mut out,
    );

    // Fragments.
    let frag = |sn: u32, more: bool, first: bool, data: &[u8]| -> TransportMessage {
        Fragment {
            reliability: Reliability::Reliable,
            more,
            sn,
            payload: ZSlice::from(data.to_vec()),
            ext_qos: fext::QoSType::DEFAULT,
            ext_first: first.then(fext::First::new),
            ext_drop: None,
        }
        .into()
    };
    t("fragment_first_more", frag(21, true, true, &[1, 2, 3, 4]), &mut out);
    t("fragment_last", frag(22, false, false, &[5, 6]), &mut out);

    // A fragmented Push: the serialized network message, split in three.
    let big_payload: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
    let pm = push(we("0/bench/image/x/_buf_cpu"), PushBody::Put(Put { payload: zbuf(&big_payload), ..Default::default() }));
    let mut pbuf = vec![];
    {
        let mut w = pbuf.writer();
        Zenoh080::new().write(&mut w, &pm).unwrap();
    }
    out.insert("fragmented_push_message".into(), Value::String(hex(&pbuf)));
    let third = pbuf.len() / 3;
    out.insert(
        "fragmented_push_fragments".into(),
        Value::Array(vec![
            Value::String(encode_transport(&frag(30, true, true, &pbuf[..third]))),
            Value::String(encode_transport(&frag(31, true, false, &pbuf[third..2 * third]))),
            Value::String(encode_transport(&frag(32, false, false, &pbuf[2 * third..]))),
        ]),
    );

    println!("{}", serde_json::to_string_pretty(&Value::Object(out)).unwrap());
}
