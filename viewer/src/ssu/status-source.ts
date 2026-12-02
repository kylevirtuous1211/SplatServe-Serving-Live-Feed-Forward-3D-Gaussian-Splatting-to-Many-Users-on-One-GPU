// Where the dashboard's server numbers come from (G28, Phase 5). The dashboard only talks to a
// StatusSource, so replacing the fake one with a real one (a WebSocket from the server, once #2
// decides how the server reports its state) changes nothing else.

export interface ServerStatus {
    time: number;          // Unix time (s) of this report
    users: number;         // users being served
    p95: number[];         // per user, seconds: the worst-case latency of that user's recent updates
    gpuMemMiB: number;     // server GPU memory in use
    fake: boolean;         // true while the numbers are made up
}

export interface StatusSource {
    // Calls `onStatus` with each new report; returns a function that stops the reports.
    subscribe(onStatus: (s: ServerStatus) => void): () => void;
}

// Made-up numbers at the scale of Kyle's progress report (G16, Opt+DepthBF16 on the RTX 6000 Ada):
// worst p95 0.074-0.087 s at capacity, 4,884 MiB for 14 users and about 25 MiB per added user.
export class FakeStatusSource implements StatusSource {
    constructor(private readonly users: number, private readonly periodMs = 1000) {}

    subscribe(onStatus: (s: ServerStatus) => void): () => void {
        const report = () => onStatus({
            time: Date.now() / 1000,
            users: this.users,
            p95: Array.from({ length: this.users }, () => 0.074 + Math.random() * 0.013),
            gpuMemMiB: Math.round(4884 - 14 * 25 + this.users * 25 + Math.random() * 4),
            fake: true,
        });
        report();
        const id = setInterval(report, this.periodMs);
        return () => clearInterval(id);
    }
}
