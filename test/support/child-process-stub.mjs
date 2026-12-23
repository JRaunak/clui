// Controllable `node:child_process` stand-in for transport tests: `spawn` returns a fake
// child whose stdin captures writes and whose stdout/stderr/close can be driven by the test.
// Created children are pushed to `globalThis.__spawns__` for the test to reach.
import { EventEmitter } from 'node:events'

class FakeStdin extends EventEmitter {
  writable = true
  destroyed = false
  writes = []
  write(s) {
    if (!this.writable) {
      const e = new Error('write after end')
      e.code = 'ERR_STREAM_WRITE_AFTER_END'
      queueMicrotask(() => this.emit('error', e))
      return false
    }
    this.writes.push(s)
    return true
  }
  end() {
    this.writable = false
  }
}

class FakeChild extends EventEmitter {
  constructor(args, opts) {
    super()
    this.spawnargs = args
    this.spawnopts = opts
    this.stdin = new FakeStdin()
    this.stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
    this.stderr = Object.assign(new EventEmitter(), { setEncoding() {} })
    this.exitCode = null
    this.signalCode = null
    this.signals = []
  }
  kill(signal = 'SIGTERM') {
    this.signals.push(signal)
    return true
  }
}

export function spawn(_cmd, args, opts) {
  const c = new FakeChild(args, opts)
  ;(globalThis.__spawns__ = globalThis.__spawns__ || []).push(c)
  return c
}

// Not exercised by the transport tests, but shell-env imports it. A callback-style stub
// that reports failure keeps `promisify(execFile)` happy without spawning anything. A test
// that needs a program to behave sets `globalThis.__execFile__(file, args, opts, done)`.
export function execFile(_file, _args, _opts, cb) {
  const done = typeof cb === 'function' ? cb : typeof _opts === 'function' ? _opts : () => {}
  if (globalThis.__execFile__) return globalThis.__execFile__(_file, _args, typeof _opts === "object" && _opts ? _opts : {}, done)
  queueMicrotask(() => done(new Error('execFile stubbed in tests'), '', ''))
}

export default { spawn, execFile }
