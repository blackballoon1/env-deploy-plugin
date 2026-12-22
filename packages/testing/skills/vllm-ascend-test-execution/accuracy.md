# Winch 模型评测：AISBench 精度验证

验证一个**已经运行**的昇腾模型 API，不部署或重启服务。当前只做精度；性能、吞吐和时延不在本流程内。用户只要求方案时停在预览，不运行任务。

## 1. 明确在哪里测、测什么

- 只准备环境时，确认评测机、待安装组件或数据集即可，不要求模型地址、阈值或评测预算，不启动试跑。
- 要求评测时提取：评测位置、服务 URL、服务公布的模型名、用例、可选阈值。缺什么问什么，能多选就不要求手写配置名。
- 本地 = DSH Host 所在环境（不是浏览器），不需要 SSH；远程 = 用 `run_ascend_evaluation` 的 `options` 列出可选目标，缺少时用 `connect_poc_test_evaluator` 登记，让用户选中或先登记指定机器，不回显凭据。不要把评测机自动当成推理机，也不要把部署面板演示数据当成真实服务。
- 阈值按用例绑定指标、单位与比较方向。没给阈值就只报分，不要求用户先建立基线。
- 先检查当前会话是否提供适用于选定机器的真实评测执行能力。没有时仍可帮选用例并生成计划，但明确「未执行：缺少本地/SSH 评测执行能力」；不调用部署工具冒充执行，不用 fake SSH、日志样例或推测生成成绩。

### SSH 评测机运维

1. 先用 `run_ascend_evaluation(action:options)` 核对目标，按需 `inspect_environment`。内置检查和正式评测无需运维权限。以下三个工具只用当前会话的 POC 连接，不用部署插件的 `ssh_exec`，不重复登记到部署工作台。
2. 用 `list_poc_test_evaluators` 核对目标和 `maintenance:true`。默认关闭，未授权时请用户在「POC 测试 → 评测机」为该机点「开启运维」，再复核。用 `poc_ssh_exec({target,command,timeoutMs?})` 做短时补充检查。按下文核对缺项，展示来源、版本、下载规模、路径、变更和脚本正文；用户明确同意后才上传、安装或下载。
3. `poc_ssh_scp({target,action,remotePath,localPath})` 使用远端绝对路径和工作区相对路径。`push` 上传时可用 `body` 代替 `localPath`，二选一；`pull` 取回指定文件。传输不覆盖，核对返回的 `sha256`。
4. 安装、下载用已审阅的脚本。经确认后调用 `run_poc_script({action:'start',target,path,sha256,confirmed:true})`，`path` 为远端 `.sh` 绝对路径，使用已核对的上传摘要。工具校验摘要后异步执行；用 `run_poc_script({action:'status',target,runId})` 查询，不重复启动。完成后复核依赖和数据，并用内置检查核对执行器看到的环境。不得用运维工具代跑正式评测。
5. 完成后提醒用户在同一入口点「关闭运维」。撤销会中断跟踪，不保证远端进程停止；状态不明先核实，不自动重跑。

## 2. 选用例并预览计划

下列是用户方案中的候选配置名，不是对任一 AISBench 版本的保证。核对锁定版本实际存在且 CLI 能解析的配置，以及它要求的数据版本、split、目录和指标。不能解析则说明哪一项不可用，不悄悄换提示模板或数据集。

| 用例 | 候选 dataset 配置 |
|---|---|
| GSM8K | `gsm8k_gen_0_shot_cot_chat_prompt.py` |
| AIME 2024 | `aime2024_gen_0_shot_chat_prompt.py` |
| AIME 2026 | `aime2026_gen_0_shot_chat_prompt.py` |
| C-Eval | `ceval_gen_0_shot_cot_chat_prompt.py` |
| MMLU | `mmlu_gen_0_shot_cot_chat_prompt.py` |
| GPQA | `gpqa_gen_0_shot_str.py` |
| MATH-500 | `math500_gen_0_shot_cot_chat_prompt.py` |
| LiveCodeBench | `livecodebench_0_shot_chat_v4_v5_v6.py` |

从评测端只读检查服务连通性和模型名、Python/venv、git、已有 AISBench 及数据、可写工作区和磁盘容量。纯 API 评测不要因评测机没有 NPU 而拒绝。列出要复用/安装/下载的项、来源与版本、运行参数、试跑与正式评估范围、产物位置。等待确认后才修改环境或发起推理；执行位置、目标或范围改变时重新确认。

## 3. 优先使用内置命令，不把查官网作为必经步骤

以下是按上面用例表和下方版本化教程整理的 Linux Bash 片段。生成计划时直接引用所需片段，只绑定本次参数；本地执行与 SSH 执行使用同一份内容。只有用户要求其他版本、所选用例未收录，或本机配置/CLI 与模板不符且本地源码不能解决时，才查对应版本文档。命令预览不表示已执行。

### 数据集预检

依据：[vLLM Ascend v0.30.0《使用 AISBench》§2：下载数据集](https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/developer_guide/evaluation/using_ais_bench.html#2-aisbench)。教程指向 AISBench 的数据集配置目录；每个用例的下载来源和目录结构以**评测机所用提交**的 `ais_bench/benchmark/configs/datasets/<用例>/README.md` 和实际加载配置为准。

1. **工作台入口**：核对 `start` 的 `dataset` 枚举和请求的年份；未接入就说明不能从工作台提交，不据此断言 AISBench 不支持，也不改跑另一年。
2. **任务配置**：在实际运行的 AISBench 版本中查找并核对所选配置。配置缺失或不能解析时报告版本和配置名；下载题目不会补上配置。
3. **题目文件**：从该配置和加载器解析目标路径（包括数据根目录覆盖项），用评测账号核对文件是否存在、可读、是否为所需年份和 split。教程中的 `ais_bench/datasets` 相对于 AISBench 仓库根，不是 venv 的父目录。例如 checkout 为 `/tmp/poc/bench/benchmark` 且未覆盖默认路径时，GSM8K 读取其下的 `ais_bench/datasets/gsm8k/test.jsonl`，AIME 2024 读取 `ais_bench/datasets/aime/aime.jsonl`。前者存在不代表后者已准备。
4. **只补缺项**：给出 README 指定的来源、解析出的目标路径、缺失文件和校验要求。先复用可信本地副本；需要下载或整理时先获授权，按下文的来源与完整性约束操作，不覆盖已有数据。准备后用加载器要求的格式、字段、年份和预期题数核验，再按约定范围试跑。缺来源、权限或校验依据就说明阻塞，不靠重新提交来探测。

### 安装与 Python 兼容性

在实际运行 AISBench 的 Linux 环境检查架构、磁盘、已有 CLI 和解释器；容器内的 Python 不等于宿主机也有。优先复用通过下文预检的环境。若缺失且用户已授权，继续使用评测账号专用的 `/tmp/poc/bench`：源码和数据在 `benchmark/`，新装的独立解释器可放在 `pythons/`，venv 在 `.venv/`，安装临时文件在 `tmp/`。正式评测产物以工作台执行器实际生成的路径为准。安装前确认空间充足、目录归属与权限正确、路径无意外软链；若 `/tmp` 是 tmpfs，还应留意内存用量。`/tmp` 可能被清理或在重启后清空，需要留存的结果应及时导出。不改系统 Python，也不覆盖全局 CLI。

1. 在该目录首次取源码：

```bash
git clone https://github.com/AISBench/benchmark.git benchmark
git -C benchmark checkout --detach "${AISBENCH_REV:?指定可信提交}"
git -C benchmark rev-parse HEAD
```
已有 checkout 则核对 origin、commit 和本地修改，不覆盖或强制切换。先看该提交的 pyproject.toml 或 setup.py 中的 requires-python / python_requires，再选解释器。**实测案例**：aarch64 上提交 6af9601 要求 Python ≥3.10，系统 3.9.9 不满足；独立 CPython 3.11.18 可用。这不是所有 AISBench 版本的永久下限。

2. 优先用已安装且满足要求的解释器。如果没有，可用环境认可的 uv 安装匹配架构的独立 Python（或使用组织提供的离线解释器）。例如已安装可信 uv 时，在上述工作目录执行：

```bash
export UV_PYTHON_INSTALL_DIR="$PWD/pythons"
uv python install 3.11
PYTHON_BIN="$(uv python find --managed-python 3.11)"
"$PYTHON_BIN" -V
```

3. **纯 API 评测优先用 CPU 版 PyTorch，不装 CUDA 依赖，也不盲目去掉 `torch`。** 评测机不做模型推理，但实测提交 `48cd5261` 的运行器经 `mmengine.device` 导入 `torch`。去掉它时 `ais_bench -h` 仍通过，正式启动却报 `ModuleNotFoundError`；CUDA 版 wheel 用 `--no-deps` 安装也会因缺 CUDA 动态库无法导入。该次安装中 cuDNN 单包约 595 MB，一度仅约 0.5 MB/s；这些是现场观测，不是固定大小或速率。先核对锁定版本的直接和传递依赖（如 `accelerate`），再选择与 CPU 架构、Python ABI 和 Linux 平台兼容且满足版本约束的 CPU wheel。优先使用 PyTorch 官方 CPU 源；下载慢时，可复用经核验的 wheelhouse 或组织认可的 HTTPS 镜像。此案例在 aarch64 / Python 3.11 上验证了 `torch 2.15.0+cpu`，不作为其他版本的默认固定值。

   首次建 venv；已有兼容环境直接复用，不在原目录上重建。下例适用于已确认需要 PyTorch 的版本。`TORCH_CPU_WHEEL` 指向已核验的本地 CPU wheel；先装 CPU wheel，并用相同版本约束后续解析，防止依赖解析又换回 CUDA 版。按锁定提交和用例另装实际所需的附加依赖，不默认装完整 `requirements/extra.txt`。

```bash
set -euo pipefail
umask 077
cd /tmp/poc/bench
mkdir -p tmp
export TMPDIR="$PWD/tmp"
test ! -e .venv && test ! -L .venv
"${PYTHON_BIN:?选择兼容解释器}" -m venv .venv
source .venv/bin/activate
python -m pip install "${TORCH_CPU_WHEEL:?提供已核验的 CPU wheel 绝对路径}"
torch_version="$(python -c 'from importlib.metadata import version; print(version("torch"))')"
constraints="$(mktemp "$TMPDIR/cpu-constraints.XXXXXXXX")"
printf 'torch==%s\n' "$torch_version" > "$constraints"
export PIP_CONSTRAINT="$constraints"
cd benchmark
python -m pip install -e ./ --use-pep517 -r requirements/api.txt
python -m pip check
python -c 'import torch; assert torch.version.cuda is None; from ais_bench.benchmark.cli.workers import WORK_FLOW'
ais_bench -h
```

4. **预检与排障**：运行器导入检查以锁定版本的实际入口为准。还要在工作台执行所用的账号、PATH 和工作目录下确认能找到同一个 CLI、解析受信模型及用例配置、加载正确 split；普通交互 SSH 里能运行，不代表后台执行器能找到。若执行器没有接入新路径，由管理员按受支持的方式配置并核验，不静默改全局软链；执行器若固定将产物写入临时目录，则如实报告实际路径和留存限制，不能仅靠改手册称产物已迁移。安装失败时定位首个有效错误；下载慢或找不到 wheel 时，核对实际文件的可达性、版本和平台标签，不凭索引首页 HTTP 200 判断。保持 HTTPS 证书验证，不重复启动并发 pip，不用 `pkill -f` 等宽泛匹配结束进程，停止前须核实是自己启动的确切 PID。安装通过不代表试跑通过或精度达标。

**GSM8K / AIME 数据准备**（每次只准备所选项。从仓库根目录运行，目标目录应是新建或已检查为空；已有数据先核验并复用。教程给出的 OSS 地址为 HTTP，此处要求调用方提供已认可的 HTTPS 镜像地址及独立可信的 SHA-256；没有校验值则标记待核验，不虚构）：

```bash
set -euo pipefail
case "${DATASET:?请选择数据集}" in
  gsm8k) dest=ais_bench/datasets; archive=gsm8k.zip ;;
  aime2024) dest=ais_bench/datasets/aime; archive=aime.zip ;;
  *) echo '此片段仅用于 GSM8K / AIME 2024' >&2; exit 2 ;;
esac
: "${DATA_URL:?缺少已认可的数据地址}" "${DATA_SHA256:?缺少预期校验值}"
mkdir -p "$dest"
cd "$dest"
test ! -e "$archive"
curl --fail --location --proto '=https' --proto-redir '=https' "$DATA_URL" -o "$archive"
printf '%s  %s\n' "$DATA_SHA256" "$archive" | sha256sum -c -
unzip -n "$archive"
```

AIME 2024 覆盖核验固定使用 AISBench README 所指的 OpenCompass 数据包中的 30 题。工作台校验解压后的 `aime.jsonl` SHA-256 `9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507`；这是已核对数据版本的内容指纹，不是发布方签名。运行后按题号核对题目、参考答案、预测和评分明细，并复算准确率；聊天摘要或仅有汇总分数不计覆盖。

### AIME 2026：锁定题目与评测配置后做全量核验

[锁定提交的 AISBench AIME 2026 README](https://github.com/AISBench/benchmark/blob/48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d/ais_bench/benchmark/configs/datasets/aime2026/README_en.md) 指向 [ModelScope evalscope/aime26](https://modelscope.cn/datasets/evalscope/aime26/summary)。默认取 AIME I + II 共 30 题，不覆盖 AIME 2024。以下为获授权后的 Linux 准备命令：使用发布方固定 revision，SHA-256 已与下载内容核对。投放前先核对工作台实际运行的 `AIS_BENCH_DATASETS_CACHE`；若配置了覆盖，脚本中根目录要换成该值（包含 `ais_bench/datasets` 的上级根，而不是数据叶子目录）。

```bash
set -euo pipefail
umask 077
cd "${AIS_BENCH_DATASETS_CACHE:-/tmp/poc/bench/benchmark}"
dest=ais_bench/datasets/aime2026
mkdir -p "$dest"
staging="$(mktemp -d "$dest/.download.XXXXXXXX")"
file="$staging/aime2026.jsonl"
curl --fail --location --proto '=https' --proto-redir '=https' \
  'https://modelscope.cn/api/v1/datasets/evalscope/aime26/repo?Revision=12ae93b463353acd4d272dbbc7dbecbcfb902642&FilePath=aime2026.jsonl' -o "$file"
printf '%s  %s\n' '52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee' "$file" | sha256sum -c -
ln -- "$file" "$dest/aime2026.jsonl"    # 目标已存在则失败；应先核验、复用已有文件
```

工作台数据集 ID `aime2026`。提交前确认题目数据的 SHA-256、30 个唯一题目、ID 1–30 及整数答案正确。自动 POC 覆盖还会对 AISBench 评测端的 `aime2026_gen_0_shot_chat_prompt.py` 做锁定提交内容校验（commit `48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d`）；配置缺失或版本不符不阻止普通评测，但该运行不能自动计入已核验覆盖。仅有合计 accuracy、缺题、题目答案/预测与逐题评分不一致，均待核验。AIME 2024 与 AIME 2026 是不同数据集及独立用例，绝不跨年替代。

### LiveCodeBench：下载固定快照，配置隔离评分后再提交

使用 [AISBench LiveCodeBench README](https://github.com/AISBench/benchmark/blob/48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d/ais_bench/benchmark/configs/datasets/livecodebench/README.md) 指定的 [LiveCodeBench 官方快照](https://huggingface.co/datasets/livecodebench/code_generation_lite/tree/0fe84c3912ea0c4d4a78037083943e8f0c4dd505)。固定 `livecodebench_0_shot_chat_v4_v5_v6`（`v4_v6`，2024-08 至 2025-05，不是累计 `release_v6`），配置目标 443 题、单次生成 `pass@1`。原生加载脚本先读取六个分片再选子集：六个文件合计约 4.49 GB，另需预留 Git LFS 对象、工作副本、每次运行独立的已验证数据副本和缓存空间；尤其不要在空间紧张的 tmpfs 上直接下载。

```bash
set -euo pipefail
umask 077
cd "${AIS_BENCH_DATASETS_CACHE:-/tmp/poc/bench/benchmark}"
mkdir -p ais_bench/datasets
cd ais_bench/datasets
test ! -e code_generation_lite && test ! -L code_generation_lite
git lfs version
GIT_LFS_SKIP_SMUDGE=1 git clone --no-checkout \
  https://huggingface.co/datasets/livecodebench/code_generation_lite code_generation_lite
cd code_generation_lite
rev=0fe84c3912ea0c4d4a78037083943e8f0c4dd505
GIT_LFS_SKIP_SMUDGE=1 git checkout --detach "$rev"
test "$(git rev-parse HEAD)" = "$rev"
git lfs pull
git lfs fsck --objects --pointers HEAD
test "$(git hash-object --no-filters code_generation_lite.py)" = c71eaf4560b476b6f5c21a5732b10457ce543321
for shard in test.jsonl test{2..6}.jsonl; do
  oid="$(git show "HEAD:$shard" | sed -n 's/^oid sha256://p')"
  printf '%s  %s\n' "$oid" "$shard" | sha256sum -c -
done
```

- 数据加载使用固定的上游 Python 脚本且可能反序列化 pickle。仅允许受信快照，校验脚本与六个 LFS 实体；准备后保护源目录权限；工作台会把核验过的脚本和分片复制到本次运行的私有目录，推理和评分使用这一份，避免在校验后复用可被替换的原始文件。保留锁定 AISBench / `datasets` 兼容版本（该提交 `datasets<=3.6.0`，不直接升级到 4.x），以及 `pyext` 等评分依赖。
- 工作台用例 ID `livecodebench`。管理员须在评测端配置**独立非 root 评测账号、rootless Podman、cgroup v2**，预装带相同 AISBench 版本与依赖的受信评分镜像，在 DSH Host 设置 `DSH_AISBENCH_LCB_SCORER_IMAGE=仓库名@sha256:完整摘要`。镜像须内置 `python3` 和 `ais_bench`，可由容器用户 `10001:10001` 执行；使用 rootless `keep-id` 将评测账号映射到该容器用户，以读取只读挂载。环境中不得有服务凭据或宿主机敏感挂载；不要在部署机的 root 会话运行评分。暂不提供镜像自动构建或拉取。
- 评测器只有在隔离预检通过后才发起在线推理（`--mode infer`），只把本次 JSONL 预测和已验数据副本挂载到断网、只读根文件系统、受资源限制的容器中做 `--mode eval`，不把在线模型配置传入。无隔离条件就不启动，不能退回普通宿主机执行 `--mode all`。原生评分器不是防分数篡改的对抗式判题系统；隔离保护的是宿主环境，未逐题验证的 `pass@1` 只报分、不判定达标。

**正式精度命令**（仅在试跑通过后；在同一 venv 中，`MODEL_CFG` 必须是已绑定真实服务且 CLI 可解析的任务配置。此处选 GSM8K，非代码执行用例可替换为上表中已核验的配置名；LiveCodeBench 禁用此命令）：

```bash
set -euo pipefail
: "${MODEL_CFG:?缺少本次模型配置名}"
ais_bench --models "$MODEL_CFG" \
  --datasets gsm8k_gen_0_shot_cot_chat_prompt.py \
  --mode all --dump-eval-details --merge-ds
```

### 准备与复用约束

- 记录实际评测机、AISBench commit、Python 版本、依赖来源和 CPU wheel 版本。运行前复用已通过上述预检的环境，不重复安装。环境检查或 API 预热失败时先定位原因，不重复提交，也不擅自重启推理服务。
- 数据优先复用。AIME：核对 `aime.zip` 的可信来源及校验信息，解压到本次使用的数据根目录，确认加载的是 **2024** 题目。GSM8K 等按锁定版本配置取数，不编下载链接。AIME 2026 和 LiveCodeBench 按各自的固定快照流程准备，不换年份或题目时间范围。
- 由 `vllm_api_general_chat` 模板派生**本次运行专用**配置，不改仓库公共模板。配置 `VLLMCustomAPIChat` 的 host/port、服务模型名 `model`、此版本要求的 `path`（如 tokenizer 须在评测端可读）、输出长度、batch、请求速率、重试与生成参数；保留 `trust_remote_code=False`。记录采样参数和 seed，未固定 seed 不承诺逐次一致。若使用 `extract_non_reasoning_content`，试跑要验证最终答案未被删掉。密钥不进命令预览、产物索引或日志。

### 在线服务配置核对

依据：[vLLM Ascend 中文 AISBench 教程](https://docs.vllm.ai/projects/ascend/zh-cn/v0.23.0/developer_guide/evaluation/using_ais_bench.html#configuration)。这是 vLLM Ascend 的版本化文档，不是 AISBench 的版本号；先对照评测端锁定的 AISBench commit。

- 在线 API 的 `attr` 为 `service`，即使评测端与服务同机也不改成 `local`。从评测端查询目标服务的 `/v1/models` 核对返回的模型 ID；`localhost` 仅指当前评测环境。为任务指定可区分的 `abbr`，保存它与本次运行的对应关系。
- 按教程预检：套用实际聊天模板后的输入 token 数 + `max_out_len` 应小于服务实际 `max_model_len`。不要把示例 `32768` 当统一输出长度。上限或最长输入未知则列为待核验，不宣称校验通过；预算不足时展示差额，协商调整，不静默截断或重启服务。

## 4. 试跑、正式执行、报告

1. 不要把 `--dry-run` 当作零推理保证：实测该提交仍发送了请求。先验证子集确实只有约定题数；未确认不要启动。每个用例先用当前版本支持的样本子集跑通同一配置：读题 → 请求 → 原始回复 → 提取答案 → 评分明细。答案错但评分有效不算链路失败。不能验证子集或评分器时说明原因，不自动全量执行。
2. 试跑与正式结果分目录。正式命令形态：`ais_bench --models <本次配置名> --datasets <已核验配置名> --mode all --dump-eval-details --merge-ds`；各选项以当前版本核验结果为准。按用例独立记录退出状态、日志、结果文件；失败不要悄悄缩小数据集或换参数重跑。
3. 将本次命令实际生成的输出目录绑定到该次任务，不按“最新时间戳”猜目录。教程示例在 `outputs/default/<时间戳>/` 下：`configs/` 留存合并配置，`summary/` 提供汇总，`results/` 提供评分，`predictions/` 提供模型回复，`logs/infer/` 与 `logs/eval/` 分别用于定位推理和评分问题。以锁定版本实际产物为准；需要日志落盘时不要默认启用 `--debug`。从实际结果文件读取指标与逐题明细，按样本 ID 对照目标 split 检查缺失、重复、无效评分；不要用 stdout 末行或进程退出码推断成绩。报告：用例/指标/单位、实测值、预期与有效样本数、失败数、执行状态、阈值判定、明细与配置位置。保存模型名、工具 commit、数据版本、实际参数及可用的模型版本信息。
4. 对于标准 GSM8K test，核对官方 split（1319 题）；按样本 ID 而非文件行序关联预测和评分，排除重复、失败、空回复。不同版本的 correct、references、predictions 可能是标量或单元素列表；先核验类型、按已知格式解包再重算，不能把非空列表当作“答对”。未知格式不猜。
4. 完整且无阈值 →「已完成 / 未设阈值」；完整且有阈值 → 按约定规则判定；缺失、异常或样本数无法核实 →「不完整 / 不判定」。试跑成绩不作正式分数。远程产物注明所属机器，不把远端路径说成浏览器下载链接。
5. 有真实任务记录时用同一运行 ID 对齐对话和右侧面板。只报告已观测阶段或有依据的计数；未接通评测面板时直接在对话给出状态，不指引用户去部署演示面板查分。
