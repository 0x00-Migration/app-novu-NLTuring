# bin/

放随包的原生程序。`acde.config.jsonc` 的 `backend.files` 会把这个目录整个带进包。

## redis-server

可选。把 Linux x86_64 的 `redis-server` 放在这里（文件名必须是 `redis-server`），
应用启动时会自动拉起它并通过 unix socket 连接，队列就走 Redis。

没有这个文件时应用照常工作：队列退到存储层（`jobs` 集合），
功能不受影响，设置页会标明当前用的是哪一种。
