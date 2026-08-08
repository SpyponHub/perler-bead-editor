import json
from openpyxl import load_workbook

# 读取 Excel 文件
wb = load_workbook(r'D:\William\Claude Project\PinDou Generator\Mard221.xlsx')
ws = wb.active

# 读取所有数据
colors = []
for i, row in enumerate(ws.iter_rows(min_row=2, values_only=True)):
    if row[1] is None:  # Code 列为空则跳过
        continue
    code = str(row[1])  # 色号
    hex_color = str(row[2]) if row[2] else '#FFFFFF'  # HEX
    rgb_str = str(row[3]) if row[3] else '255,255,255'  # RGB

    # 解析 RGB
    rgb_parts = rgb_str.split(',')
    r = int(rgb_parts[0].strip())
    g = int(rgb_parts[1].strip())
    b = int(rgb_parts[2].strip())

    # 色号名称（用 Code 作为名称）
    name = code

    # H1 是透明色，特殊处理
    if code == 'H1':
        hex_color = 'transparent'

    colors.append({
        'id': i,
        'code': code,
        'name': name,
        'hex': hex_color,
        'r': r,
        'g': g,
        'b': b,
        'isTransparent': code == 'H1'
    })

# 输出 JSON
print(json.dumps(colors, indent=2))
print(f"\n总共 {len(colors)} 种颜色")