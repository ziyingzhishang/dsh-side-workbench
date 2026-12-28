import { writeFileSync } from 'node:fs';

export const name = 'r3m1-consumer';
export const inject = ['workbench'];

export function apply(ctx) {
  const out = process.env.R3M1_POC_OUT;
  const assets = ctx.workbench?.assets;
  const checks = {};
  try {
    if (!assets) throw new Error('ctx.workbench.assets unavailable');
    checks.serviceInjected = true;
    const base = '/tmp/r3m1-assets';
    const disposeHtml = assets.register('review.html', `${base}/review.html`, 'review-workbench');
    assets.register('review.css', `${base}/review.css`, 'review-workbench');
    assets.register('review-shell.js', `${base}/review-shell.js`, 'review-workbench');
    checks.registered = assets.list().length === 3;
    checks.registeredDuringInject = assets.get('review.html') === `${base}/review.html`;

    try {
      assets.register('review.html', `${base}/other.html`, 'other-owner');
      checks.duplicateRejected = false;
    } catch (error) {
      checks.duplicateRejected = /already registered/.test(String(error.message));
    }
    try {
      assets.register('bad name.js', `${base}/bad.js`, 'review-workbench');
      checks.invalidNameRejected = false;
    } catch {
      checks.invalidNameRejected = true;
    }
    try {
      assets.register('relative.js', 'relative.js', 'review-workbench');
      checks.relativePathRejected = false;
    } catch {
      checks.relativePathRejected = true;
    }

    const disposeTemp = assets.register('probe-temp.js', `${base}/probe-temp.js`, 'review-workbench');
    checks.tempRegistered = assets.get('probe-temp.js') !== null;
    disposeTemp();
    checks.disposerRevoked = assets.get('probe-temp.js') === null;
    checks.disposerIsOwnerScoped = (() => {
      assets.register('owner-temp.js', `${base}/owner-temp.js`, 'review-workbench');
      const wrongOwner = assets.unregister('owner-temp.js', 'other-owner');
      const rightOwner = assets.unregister('owner-temp.js', 'review-workbench');
      return wrongOwner === false && rightOwner === true && assets.get('owner-temp.js') === null;
    })();

    // 模拟节点卸载：ctx.effect 的清理函数与 Cordis fiber 卸载走同一机制。
    let effectCleanupRan = false;
    const effectDispose = ctx.effect(() => () => {
      effectCleanupRan = true;
      // 故意执行两次，验证清理幂等。
      assets.unregister('effect-temp.js', 'review-workbench');
      assets.unregister('effect-temp.js', 'review-workbench');
    }, 'r3m1-poc: effect cleanup');
    assets.register('effect-temp.js', `${base}/effect-temp.js`, 'review-workbench');
    effectDispose();
    checks.effectCleanupRan = effectCleanupRan;
    checks.effectRevoked = assets.get('effect-temp.js') === null;
    checks.finalThreeAssets = assets.list().length === 3 && assets.get('review.html') !== null;
    checks.registeredAfterCleanup = assets.list().map((item) => item.name).sort().join(',');
    checks.ok = Object.entries(checks).every(([key, value]) => key === 'registeredAfterCleanup' || value === true);
  } catch (error) {
    checks.ok = false;
    checks.error = String(error?.stack || error);
  }
  if (out) writeFileSync(out, JSON.stringify({ plugin: name, checks }, null, 2));
}
