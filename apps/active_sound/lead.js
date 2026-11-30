'use strict';
/*
 * lead.js (myapp-id7 0.8.0) - delay compensation for the phone route.
 *
 * The phone page synthesizes the sound and plays it through CarPlay / Bluetooth: 48 kHz stereo on every
 * speaker, mixed with the music, but 0.2-0.5 s late. The car side therefore sends the virtual engine a
 * little ahead: the rate of change of rpm and load (smoothed over ~120 ms) times the lead.
 * Rises are followed up to 9000 rpm/s; falls (gear changes, lifting off) only up to 3000 rpm/s, since a
 * drop is sudden anyway and over-predicting it would sound like a stumble. The result stays inside the
 * profile's idle..redline and load 0..1. The head unit's own outputs are never led (they are not late).
 */
const RISE = 9000;       // rpm/s
const FALL = 3000;       // rpm/s
const LOAD_RATE = 4;     // load units/s
const SMOOTH = 0.12;     // s
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

class Lead {
    constructor() { this.reset(); }
    reset() { this.prev = null; this.rpmRate = 0; this.loadRate = 0; }
    /** One sample per tick: time (ms), virtual rpm, load 0..1, whether the engine runs. */
    push(t, rpm, load, running) {
        if (!running || !Number.isFinite(rpm) || !Number.isFinite(load)) { this.reset(); return; }
        const p = this.prev;
        if (p) {
            const dt = (t - p.t) / 1000;
            if (dt > 0.005 && dt < 0.5) {
                const k = Math.min(1, dt / SMOOTH);
                this.rpmRate += k * ((rpm - p.rpm) / dt - this.rpmRate);
                this.loadRate += k * ((load - p.load) / dt - this.loadRate);
            } else if (dt >= 0.5) { this.rpmRate = 0; this.loadRate = 0; }
        }
        this.prev = { t, rpm, load };
    }
    /** rpm / load leadMs ahead; lo..hi: the profile's idle..redline. leadMs 0: unchanged. */
    ahead(rpm, load, leadMs, lo, hi) {
        if (!(leadMs > 0) || !this.prev) return { rpm, load };
        const s = Math.min(leadMs, 800) / 1000;
        const dr = clamp(this.rpmRate * s, -FALL * s, RISE * s);
        const dl = clamp(this.loadRate * s, -LOAD_RATE * s, LOAD_RATE * s);
        return { rpm: clamp(rpm + dr, Math.min(lo, rpm), Math.max(hi, rpm)), load: clamp(load + dl, 0, 1) };
    }
}

module.exports = { Lead, RISE, FALL };
