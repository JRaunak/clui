import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { TransitionPlayer } from './transition-player-v2.mjs';

const selection = process.env.CLUI_PET_PACKAGE_SELECTION
  ? JSON.parse(readFileSync(resolve(process.env.CLUI_PET_PACKAGE_SELECTION), 'utf8'))
  : { packages: Object.fromEntries(JSON.parse(readFileSync(resolve(process.env.CLUI_PET_REGISTRY || 'references/runtime-roster.json'), 'utf8')).avatars.map(a => [a.id, a.package])) };
const phase = (frames, durationsMs, playback = 'once') => ({ frames, durationsMs, playback });

for (const [avatar, packagePath] of Object.entries(selection.packages)) {
  test(`${avatar}: configurable entry, hold, exit and interruption sequences/timing`, () => {
    const original = readFileSync(resolve(packagePath, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(original);
    const action = manifest.actions['read-book'];
    const available = Object.values(action.phases).flatMap(p => p.frames);
    const unique = [...new Map(available.map(f => [JSON.stringify(f), f])).values()];
    assert.ok(unique.length >= 3);
    const [a, b, c] = unique;
    action.phases = {
      entry: phase([c, a, b], [30, 170, 50]),
      hold: phase([b, c], [90, 230], 'loop'),
      exit: phase([a, c, b], [70, 110, 190]),
    };
    const paths = {
      entry: [[c, b], [a, b], [b]],
      hold: [[b, a, c], [c, a, b]],
    };
    manifest.reviewTransitionPolicy['read-book'] = {
      interruptionPaths: paths,
      interruptionDurationsMs: {
        complete: { entry: [[120, 80], [140, 60], [100]], hold: [[40, 130, 200], [50, 160, 220]] },
        cancel: { entry: [[40, 70], [50, 80], [90]], hold: [[60, 90, 120], [70, 100, 130]] },
        interrupt: { entry: [[80, 30], [90, 40], [50]], hold: [[80, 110, 140], [90, 120, 150]] },
      },
    };
    const player = new TransitionPlayer(manifest);
    player.activate('read-book', 42);
    assert.deepEqual(player.frame(), c);
    player.advance(29); assert.deepEqual(player.frame(), c);
    player.advance(1); assert.deepEqual(player.frame(), a);
    player.advance(170); assert.deepEqual(player.frame(), b);
    player.advance(50); assert.equal(player.phaseName, 'hold');
    assert.deepEqual(player.frame(), b);
    player.advance(90); assert.deepEqual(player.frame(), c);
    player.advance(230); assert.deepEqual(player.frame(), b);
    player.advance(32000); assert.equal(player.phaseName, 'hold');
    player.finish('complete', 41); assert.equal(player.cleanup, null);
    player.finish('complete', 42);
    assert.deepEqual(player.cleanup, phase([b, a, c], [40, 130, 200]));
    player.advance(369); assert.equal(player.id, 'read-book');
    player.advance(1); assert.equal(player.id, 'idle');

    player.activate('read-book', 43);
    player.advance(30); player.finish('cancel', 43);
    assert.deepEqual(player.cleanup, phase([a, b], [50, 80]));
    player.advance(129); assert.equal(player.id, 'read-book');
    player.advance(1); assert.equal(player.id, action.onCancel);

    player.activate('read-book', 44);
    player.advance(30); player.start('thinking', 45);
    assert.deepEqual(player.cleanup, phase([a, b], [90, 40]));
    player.advance(130); assert.equal(player.id, 'thinking');

    delete manifest.reviewTransitionPolicy['read-book'];
    player.activate('read-book', 46); player.advance(250);
    player.finish('complete', 46);
    assert.deepEqual(player.cleanup, phase([b, c, b], [70, 110, 190]));
    player.advance(70); assert.deepEqual(player.frame(), c);
    player.advance(110); assert.deepEqual(player.frame(), b);
    player.advance(190); assert.equal(player.id, 'idle');

    action.phases.hold = phase([c], [400], 'static');
    player.activate('read-book', 47); player.advance(1000000);
    assert.equal(player.phaseName, 'hold'); assert.deepEqual(player.frame(), c);
    assert.equal(readFileSync(resolve(packagePath, 'manifest.json'), 'utf8'), original);
  });
}
