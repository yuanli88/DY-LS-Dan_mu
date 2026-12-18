'use strict';

// HTTP 响应的两个小工具。

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// 读请求体并解析 JSON。超过上限时 reject（带 status=413），由路由层回 413，
// 不能像以前那样只 destroy 不 settle —— 那样请求会一直挂着没有响应。
// 超限后停止累积但继续把剩余数据排空（req.resume），避免客户端拿到连接重置而不是 413
function readBody(req, limit) {
  const max = Number.isFinite(limit) ? limit : 4096;
  return new Promise((resolve, reject) => {
    let s = '';
    let done = false;
    const fail = (status, msg) => {
      if (done) return;
      done = true;
      const err = new Error(msg);
      err.status = status;
      reject(err);
    };
    req.on('data', (c) => {
      if (done) return;
      if (s.length + c.length > max) {
        fail(413, `请求体超过 ${max} 字节`);
        try { req.resume(); } catch {}
        return;
      }
      s += c;
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => fail(400, '请求体读取失败'));
  });
}

module.exports = { json, readBody };
