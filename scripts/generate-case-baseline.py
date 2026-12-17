"""Generate and reopen the editable, plugin-wide POC offline case inventory."""
from pathlib import Path
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill

out = Path(__file__).resolve().parents[1] / 'packages/testing/resources/baselines/poc-offline-v2.xlsx'
out.parent.mkdir(parents=True, exist_ok=True)
rows = [('编号', '模块', '事项', '操作步骤', '结果'),
        ('ACC-GSM8K', '精度', 'GSM8K 全量精度验收（示例）', '使用 AISBench 运行 GSM8K 标准 test 全量 1319 题，核对逐题样本完整度和准确率。', '示例预期：准确率不低于 80%，非客户验收标准。'),
        ('ACC-AIME2024', '精度', 'AIME 2024 全量精度测量', '运行 AIME 2024 全量测试，核对题数，记录准确率。', ''),
        ('PERF-001', '性能', '记录指定并发下的推理吞吐', '固定模型、输入长度与并发，运行负载后记录吞吐和延迟。', ''),
        ('STAB-001', '长稳', '持续负载下观测服务', '按项目约定时长持续发送请求，汇总各时段错误率。', ''),
        ('REL-001', '可靠性', '服务重启后恢复推理', '在获准的测试环境按项目步骤重启服务，待就绪后发起验证请求。', '示例预期：服务就绪且验证请求成功。')]
rows = [('模块', '测试验证项', '预置条件', '测试步骤', '预期结果', '测试结果', '执行时间'),
        *((module, title, '', steps, expected, '', '') for _, module, title, steps, expected in rows[1:])]
wb = Workbook(); ws = wb.active; ws.title = 'POC 离线基线'
for row in rows:
    ws.append(row)
# Keep manually entered execution times as text so Excel does not store serial numbers.
for row in range(2, len(rows) + 1):
    ws.cell(row, 7).number_format = '@'
for cell in ws[1]:
    cell.font = Font(bold=True, color='FFFFFF'); cell.fill = PatternFill('solid', fgColor='22567A')
for row in list(ws.rows)[1:]:
    for cell in row:
        cell.alignment = Alignment(vertical='top', wrap_text=True)
    ws.row_dimensions[row[0].row].height = 38
for col, width in zip('ABCDEFG', [14, 36, 28, 66, 45, 30, 24]):
    ws.column_dimensions[col].width = width
ws.freeze_panes = 'A2'
wb.save(out)
reopened = load_workbook(out, data_only=False)
try:
    checks = (
        (reopened.sheetnames == ['POC 离线基线'], '工作表名称或数量不符合预期'),
        ([tuple(v or '' for v in row) for row in reopened.active.values] == rows,
         '工作表内容与生成数据不一致'),
        (reopened.active.freeze_panes == 'A2' and reopened.active['A1'].font.bold,
         '冻结窗格或表头样式不符合预期'),
        (not any(c.data_type == 'f' for row in reopened.active for c in row),
         '工作簿中不应包含公式'),
    )
    failures = [message for passed, message in checks if not passed]
    if failures:
        raise RuntimeError('生成的基线工作簿校验失败：' + '；'.join(failures))
finally:
    reopened.close()
