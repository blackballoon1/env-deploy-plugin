# 评测环境准备与复查

1. 用 `list_poc_test_evaluators` 复核当前会话的目标和端口。按用户选定的评测端、可选模型配置调用 `inspect_environment`，记录检查时间。先判断目标需要哪种工具，仅处理相应缺口。
2. 按[评测机运维](accuracy.md#ssh-评测机运维)核对运维权限和用户授权范围。准备前列明目标、目录、来源、版本、空间需求与可能写入的文件。只在已授权范围内下载或安装。避免覆盖原有环境，保留旧解释器和原配置以便回退。
3. 使用评测账号的独立虚拟环境。按目标架构、Python 版本和可信依赖源选择包。离线安装使用已核验的本地 wheel 目录和对应环境的 `python -m pip install --no-index --find-links <目录> <已确认的包规格>`。用同一解释器执行 `python -m pip check`。Host 环境变量中的远端路径均填写评测机绝对路径。

## AISBench 精度与自然长度性能

按[精度手册](accuracy.md#安装与-python-兼容性)核对锁定提交、CLI、运行器导入和 CPU 依赖。确认 `DSH_AISBENCH_CWD` 与评测账号实际工作目录一致，区分工作目录与 `AIS_BENCH_DATASETS_CACHE`。按来源和许可获取指定版本，先在独立目录核对文件和摘要，再按授权放入对应数据根目录。

- AISBench 数据集性能、定长和并发摸高使用同一配置查找规则。授权短名如 `qwen3-6`，对应工作目录下 `ais_bench/benchmark/configs/models/` 及其子目录中的 `qwen3-6.py`。不要附加两遍后缀，也不要将连字符与下划线互换。只允许模型目录内非空、可读且不超过 64 KiB 的普通文件，允许指向目录内文件的链接。多个同名文件的字节完全一致时可继续，内容不同时先确认目标配置。不要猜选或自动删除文件。
- 若模型目录缺失，核对 Host 的 `DSH_AISBENCH_CWD` 是否指向评测端包含 `ais_bench` 的项目根目录。未设置时，定长默认用 `/tmp/poc/bench/benchmark`，AISBench 使用专用 CLI 时采用该目录，其他 CLI 默认用评测账号的主目录。配置已找到但性能预检仍失败时，另查配置格式、分词器和数据集模板，不要仅凭通用错误推断文件缺失。
- GSM8K 的精度和性能测试集可能来自不同目录。分别核对测试集，性能另查同目录的 train.jsonl。AIME 按年份核对。界面列出的锁定题量供比较，实测有效题数以运行证据为准。
- TextVQA 分别检查题目、标注与 train_images。图片目录最多抽查前 64 项，无法据此断言所有图片齐全。
- LiveCodeBench 核对脚本摘要与 test.jsonl、test2.jsonl 至 test6.jsonl 的大小。另需已锁定的断网评分镜像。不要在宿主机执行生成代码。

## EvalScope 性能

新建任务见[执行手册](evalscope-suite.md)。直连定长、混长和最多 256 次请求的自然长度 GSM8K 自带题面。其他需要本地题库的场景在评测工作目录准备 gsm8k.jsonl（每行 question）或 prompts.jsonl（每行 prompt），使用 UTF-8，每行一个 JSON 对象，题面去重，文件最大 64 MiB。自然长度需要覆盖最坏请求总量。定长和混长另需 transformers、tokenizers、tokenizers/<受信模型配置名>/ 下完整的本地快速分词器与聊天模板。模型服务提供模型列表时核对 ID，提供 max_model_len 时检查容量。预览不读取远端文件，确认执行后按批检查。

单建 Python ≥3.11 的虚拟环境，安装 `evalscope[perf]==1.16.0`，复查 aiohttp 和 openai。设置 `DSH_EVALSCOPE_PYTHON` 与 `DSH_EVALSCOPE_CWD`，按[主手册](SKILL.md)在工作目录配置 evalscope-models.json。仅使用可信网络内的无鉴权直连服务。重复提示词无需题集。真实题面性能使用工作目录下的 `aime2024.jsonl`，与 AISBench 的 AIME 2024 锁定版内容一致。文件须为普通文件，SHA-256 为 `9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507`。仅发送题面，按文件顺序选前 N 题并将题内换行转为空格。缺件或摘要不符时停止，禁止自动改用重复提示词。

## 定长前缀与摸高

默认 python3 缺少 tokenizers 时可使用[内置词表解析](fixed-prefix.md)。其他格式可用 `DSH_AISBENCH_FIXED_PYTHON` 指定装有兼容 tokenizers 的解释器。检查受信模型配置的静态 path 和分词器文件。准备阶段无需向模型发请求。

## 复查

在相同目标和配置上重新执行只读检查，列出已解决、仍缺失、未核验的项目。配置不生效时核对 Host 进程实际加载的变量。依赖冲突时保留原环境，恢复原解释器配置。只要求准备环境时到此结束，正式评测另按预览确认流程执行。
