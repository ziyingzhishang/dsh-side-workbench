// R3-2 隔离真机：工作台 Host 端口固定 45831，真实用户桌面 DSH 已占用该端口。
// 通过 Electron-as-Node 的 --import 预载，仅在隔离测试进程中把 45831 改写到测试端口，不改产品源码。
import net from 'node:net';
const from = Number(process.env.R3T2_REMAP_FROM || 45831);
const to = Number(process.env.R3T2_REMAP_TO || 0);
if (to > 0 && to !== from) {
  const orig = net.Server.prototype.listen;
  net.Server.prototype.listen = function patchedListen(...args) {
    if (args[0] === from) args[0] = to;
    else if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) && args[0].port === from) args[0] = { ...args[0], port: to };
    return orig.apply(this, args);
  };
}
