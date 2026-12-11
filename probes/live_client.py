#!/usr/bin/env python
"""Headless browsers for the live server (bench/live_server.py, issue #20): each simulated user connects to /user,
uploads a 512x288 JPEG of the next frame of its clip whenever the server sends `capture`, reads each SSU1 result's
header and answers `shown` at once, as a browser does after drawing it. One dashboard listens on /control and
writes every event to <out>/control.jsonl. Prints, per user, results received and the e2e p50 / p95 the server
reported, and checks the protocol (exit 1 on a violation).

  python probes/live_client.py --users 4 --duration 30 [--url ws://127.0.0.1:8765] [--out dir] [--stagger 0.5]
                               [--video path] [--close-code 1001]
"""
import argparse, asyncio, json, struct, time
from pathlib import Path


def frames_of(video, count=48):
    import imageio.v2 as iio, io
    from PIL import Image
    out = []
    for index, array in enumerate(iio.get_reader(video)):
        if index >= count:
            break
        buffer = io.BytesIO()
        Image.fromarray(array).convert("RGB").resize((512, 288), Image.BILINEAR).save(buffer, "JPEG", quality=90)
        out.append(buffer.getvalue())
    return out


def ssu_header(data):
    if data[:4] != b"SSU1":
        raise ValueError("not SSU1")
    (length,) = struct.unpack("<I", data[4:8])
    return json.loads(data[8:8 + length])


async def user(index, args, frames, results):
    import websockets
    record = results[index] = {"admitted": None, "captures": 0, "results": [], "errors": [], "rejected": False}
    await asyncio.sleep(index * args.stagger)
    try:
        async with websockets.connect(args.url + "/user", max_size=None, origin="http://localhost:5173") as socket:
            deadline = time.time() + args.duration
            while time.time() < deadline:
                try:
                    message = await asyncio.wait_for(socket.recv(), timeout=max(0.1, deadline - time.time()))
                except asyncio.TimeoutError:
                    break
                if isinstance(message, bytes):
                    header = ssu_header(message)
                    if header["user"] != record["admitted"]["rank"]:
                        record["errors"].append(f"result for user {header['user']}")
                    if "restored" in header:  # SplatVisor: a snapshot's picture, outside the keyframe order
                        record.setdefault("restored", []).append(header["restored"])
                        continue
                    record["results"].append({"keyframe": header["keyframe"], "recv": time.time(), "bytes": len(message),
                                              "server_end": header["server_end"], "release": header["release"]})
                    await socket.send(json.dumps({"event": "shown", "keyframe": header["keyframe"]}))
                    continue
                event = json.loads(message)
                if event["event"] == "admitted":
                    record["admitted"] = event
                elif event["event"] == "capture":
                    record["captures"] += 1
                    await socket.send(frames[(index * 7 + event["keyframe"]) % len(frames)])
            await socket.close(args.close_code)
    except websockets.exceptions.ConnectionClosed as closed:
        if closed.rcvd and closed.rcvd.code == 4001:
            record["rejected"] = True
        elif closed.rcvd and closed.rcvd.code == 4003:  # SplatVisor: evicted by the operator
            record["evicted"] = True
        else:
            record["errors"].append(f"closed {closed.rcvd.code if closed.rcvd else None}")


async def control(args, events, stop):
    import websockets
    async with websockets.connect(args.url + "/control?preview=1", max_size=None) as socket:
        while not stop.is_set():
            try:
                message = await asyncio.wait_for(socket.recv(), timeout=0.5)
            except asyncio.TimeoutError:
                continue
            if isinstance(message, bytes):
                events.append({"event": "_preview", "user": ssu_header(message)["user"]})
            else:
                events.append(json.loads(message))


async def run(args):
    frames = frames_of(args.video)
    results, events, stop = {}, [], asyncio.Event()
    watcher = asyncio.ensure_future(control(args, events, stop))
    await asyncio.sleep(0.5)
    await asyncio.gather(*(user(index, args, frames, results) for index in range(args.users)))
    await asyncio.sleep(1.0)
    stop.set()
    await watcher
    return results, events


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="ws://127.0.0.1:8765")
    parser.add_argument("--users", type=int, default=4)
    parser.add_argument("--duration", type=float, default=30)
    parser.add_argument("--stagger", type=float, default=0.5, help="seconds between users' connects")
    parser.add_argument("--video", default="third_party/data/kitti360/kitti360.mp4")
    parser.add_argument("--close-code", type=int, default=1001)
    parser.add_argument("--out")
    args = parser.parse_args()
    results, events = asyncio.run(run(args))
    if args.out:
        Path(args.out).mkdir(parents=True, exist_ok=True)
        Path(args.out, "control.jsonl").write_text("".join(json.dumps(event) + "\n" for event in events))
        Path(args.out, "users.json").write_text(json.dumps(results, indent=1))
    problems = []
    kinds = {}
    for event in events:
        kinds[event["event"]] = kinds.get(event["event"], 0) + 1
    if not events or events[0]["event"] != "snapshot":
        problems.append("the dashboard's first event is not snapshot")
    for index, record in sorted(results.items()):
        if record["rejected"]:
            print(f"user {index}: rejected (4001)")
            continue
        rank = record["admitted"]["rank"] if record["admitted"] else None
        e2e = sorted(event["e2e"] for event in events if event["event"] == "shown" and event["rank"] == rank)
        keyframes = [result["keyframe"] for result in record["results"]]
        if keyframes != sorted(set(keyframes)):
            problems.append(f"user {index}: results out of order or repeated")
        if record["errors"]:
            problems.append(f"user {index}: {record['errors']}")
        pick = lambda q: e2e[min(len(e2e) - 1, int(q * len(e2e)))] if e2e else float("nan")
        print(f"user {index} (rank {rank}): {record['captures']} captures, {len(keyframes)} results, "
              f"e2e p50 {pick(.5) * 1000:.0f} ms p95 {pick(.95) * 1000:.0f} ms")
    print("control events:", json.dumps(kinds, sort_keys=True))
    for problem in problems:
        print("PROBLEM:", problem)
    if problems:
        raise SystemExit(1)
    print("LIVE_CLIENT_OK")


if __name__ == "__main__":
    main()
