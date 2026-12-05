# Winch 模型评测：AISBench 精度验证

验证一个**已经运行**的昇腾模型 API，不部署或重启服务。当前只做精度；性能、吞吐和时延不在本流程内。用户只要求方案时停在预览，不运行任务。

## 1. 明确在哪里测、测什么

- 从原话提取：评测位置、服务 URL、服务公布的模型名、用例、可选阈值。缺什么问什么，能多选就不要求手写配置名。
- 本地 = DSH Host 所在环境（不是浏览器），不需要 SSH；远程 = 用 `run_ascend_evaluation` 的 `options` 列出可选目标，缺少时用 `record_ascend_machines` 登记，让用户选中或先登记指定机器，不回显凭据。不要把评测机自动当成推理机，也不要把部署面板演示数据当成真实服务。
- 阈值按用例绑定指标、单位与比较方向。没给阈值就只报分，不要求用户先建立基线。
- 先检查当前会话是否提供适用于选定机器的真实评测执行能力。没有时仍可帮选用例并生成计划，但明确「未执行：缺少本地/SSH 评测执行能力」；不调用部署工具冒充执行，不用 fake SSH、日志样例或推测生成成绩。

## 2. 选用例并预览计划

下列是用户方案中的候选配置名，不是对任一 AISBench 版本的保证。核对锁定版本实际存在且 CLI 能解析的配置，以及它要求的数据版本、split、目录和指标。不能解析则说明哪一项不可用，不悄悄换提示模板或数据集。

| 用例 | 候选 dataset 配置 |
|---|---|
| GSM8K | `gsm8k_gen_0_shot_cot_chat_prompt.py` |
| AIME 2024 | `aime2024_gen_0_shot_chat_prompt.py` |
| C-Eval | `ceval_gen_0_shot_cot_chat_prompt.py` |
| MMLU | `mmlu_gen_0_shot_cot_chat_prompt.py` |
| GPQA | `gpqa_gen_0_shot_str.py` |
| MATH-500 | `math500_gen_0_shot_cot_chat_prompt.py` |
| LiveCodeBench | `livecodebench_code_generate_lite_gen_0_shot_chat.py` |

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

在实际运行 AISBench 的 Linux 环境检查架构、磁盘、已有 CLI 和解释器；容器内的 Python 不等于宿主机也有。先运行已有 CLI 的帮助命令，能用则不重装。若缺失且用户已授权，使用评测账号专有的 '/tmp/poc/bench'（/tmp 可能被清理）；检查目录归属、权限与符号链接，不用 sudo 改系统 Python，不删旧 venv。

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

3. 首次创建 venv 并安装；已有兼容 venv 从 activate 开始复用。若 .venv 为旧版本则停下，另建新环境并安排切换，不在原目录上重建。

```bash
set -eu
test ! -e .venv && test ! -L .venv || exit 1
"${PYTHON_BIN:?选择兼容解释器}" -m venv .venv
source .venv/bin/activate
cd benchmark
python -m pip install -e ./ --use-pep517
python -m pip install -r requirements/api.txt
python -m pip install -r requirements/extra.txt
ais_bench -h
```

4. 安装失败只报失败阶段和首个有效错误。Python 版本不匹配就换解释器；若报 ReadTimeout 或 No matching distribution，检查具体依赖的版本、架构 wheel、索引和**文件下载**可达性，不凭索引首页 HTTP 200 判定可用。允许时仅对本次安装设置 PIP_INDEX_URL 指向认可的 HTTPS 镜像，或用已有 wheelhouse；不要关闭证书验证，不重复启动并发 pip，更不要终止他人的安装进程。安装通过仅表示工具可用，不表示模型精度通过。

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

**正式精度命令**（仅在试跑通过后；在同一 venv 中，`MODEL_CFG` 必须是已绑定真实服务且 CLI 可解析的任务配置。此处选 GSM8K，其他用例只替换为上表中已核验的配置名）：

```bash
set -euo pipefail
: "${MODEL_CFG:?缺少本次模型配置名}"
ais_bench --models "$MODEL_CFG" \
  --datasets gsm8k_gen_0_shot_cot_chat_prompt.py \
  --mode all --dump-eval-details --merge-ds
```

### 准备与复用约束

- 优先复用经核验的环境。需要源码安装时，在独立工作目录和 venv 中从 `https://github.com/AISBench/benchmark.git` 获取选定版本并记录 commit。在仓库根目录用该 venv 的 Python 执行 `python -m pip install -e ./ --use-pep517`，按选定用例和版本安装 `requirements/api.txt`、`requirements/extra.txt` 中所需依赖。用同一环境执行 `ais_bench -h` 并检查配置可解析；仅帮助命令成功不算试跑通过。
- 数据优先复用。AIME：核对 `aime.zip` 的可信来源及校验信息，解压到本次使用的数据根目录，确认加载的是 **2024** 题目。GSM8K 等按锁定版本配置取数，不编下载链接。LiveCodeBench：用 Git LFS 获取 `livecodebench/code_generation_lite`，记录 revision/题目时间范围，确认文件不是 LFS 指针。执行生成代码必须使用无凭据、断网且有资源限制的隔离环境；不具备时跳过此项并说明原因。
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
