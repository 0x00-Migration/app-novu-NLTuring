# bin/

放随包的原生程序。`acde.config.jsonc` 的 `backend.files` 会把这个目录整个带进包。

## redis-server

应用启动时会自动拉起它并通过 unix socket 连接，队列就走 Redis。
没有这个文件时应用照常工作：队列退到存储层（`jobs` 集合），
功能不受影响，设置页会标明当前用的是哪一种。

**当前文件**

| 项 | 值 |
|---|---|
| 来源 | PyPI `redislite` 6.2.912183 的 `manylinux_2_17_x86_64` wheel（Redis 6.2.14） |
| 文件 | `redislite/bin/redis-server`，未改动 |
| 大小 | 6,744,216 字节 |
| SHA256（wheel） | `830cdb0551ba54eb…`（完整值见 PyPI 文件页） |
| SHA256（二进制） | `e812d172f2b85b3f1303608a77fe9fc9b37727f6233cc94d7c9b996f17012be3` |
| 格式 | ELF 64-bit x86-64，动态链接 |
| 依赖 | `libc.so.6` `libm.so.6` `libdl.so.2` `librt.so.1` `libpthread.so.0`，最高 GLIBC 2.14 |
| 许可 | BSD-3-Clause（Redis 6.2 的许可；Redis 7.4 起才换成 RSALv2/SSPL/AGPL） |

选它的理由：Debian 和 packages.redis.io 的 `redis-server` 都要拖上 OpenSSL、libsystemd、
jemalloc 等一串库，而这些库在精简的 Dopame OS 上未必有；redislite 的构建只用 glibc 基础库，
不带 TLS 和 systemd 支持，正好够用（本应用只通过本机 unix socket 连它，不需要 TLS）。

**换一版**

把新的 Linux x86_64 `redis-server` 覆盖成同名文件即可，注意确认依赖的库在目标系统上都有：

```bash
python -c "print(open('bin/redis-server','rb').read()[:4])"   # 应该是 b'\x7fELF'
objdump -p bin/redis-server | grep NEEDED                          # 列依赖
```

**平台**

`bin/redis-server` 是 Linux 二进制。在 Windows / macOS 上应用会直接跳过它
（见 `src/server/redis.ts` 的 `bundledRedisSupported`），队列走存储层，不会去启动一个必然失败的进程。
