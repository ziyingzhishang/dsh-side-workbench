// 产物自己的相对 ESM：证明隔离 origin 后仍能使用模块与同源相对资源。
const response = await fetch('./data.json');
const data = await response.json();
window.__artifactDemo = {
  loaded: true,
  module: true,
  data,
  origin: location.origin,
};
