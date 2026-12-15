/* git 校验专职 worker：被 server.js 以 node 子进程常驻拉起，stdio JSON 行协议。
   存在缘由：Windows 上宿主 node 进程会随机进入「spawn 子进程永久失败（exit 5）」的
   不可恢复坏态（与 spawn 次数/并发/时长均无关，根因在系统层），故 server 自身不 spawn git，
   由本 worker 隔离执行；worker 一旦连续失败（坏态征兆）即自杀退出，server 检测到 exit
   自动重生——新进程链的 spawn 能力天然恢复。 */
const { execFileSync } = require('child_process');
const readline = require('readline');

const rl = readline.createInterface({ input: process.stdin, terminal: false });
let failStreak = 0;

function reply(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

rl.on('line', line => {
  let req;
  try { req = JSON.parse(line); } catch (_) { return; }
  const { id, root, args, input } = req;
  try {
    const out = execFileSync('git', args, {
      cwd: root, timeout: 15000, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
      ...(input ? { input } : {})
    });
    failStreak = 0;
    reply({ id, ok: true, code: 0, stdout: out.toString() });
  } catch (e) {
    // code 128 = git 自身可信业务失败（对象不存在等），不算坏态征兆
    const code = typeof e.status === 'number' ? e.status : 1;
    if (code !== 128) {
      if (++failStreak >= 3) { reply({ id, ok: false, code, stdout: '' }); setTimeout(() => process.exit(2), 100); return; }
    } else failStreak = 0;
    reply({ id, ok: false, code, stdout: String(e.stdout || '') });
  }
});
rl.on('close', () => process.exit(0)); // server 退出时随之退出，不留孤儿
