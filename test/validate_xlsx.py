"""读取导出的 .xlsx 并输出 JSON 摘要（供 e2e 校验用，依赖 openpyxl：pip install openpyxl）"""
import sys
import json
import openpyxl
import zipfile


def cell(v):
    if v is None:
        return ''
    if isinstance(v, (int, float, bool, str)):
        return v
    return str(v)


def main(path):
    wb = openpyxl.load_workbook(path)
    sheets = []
    for name in wb.sheetnames:
        ws = wb[name]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        header = [str(v) if v is not None else '' for v in rows[0]] if rows else []
        cells = [[cell(v) for v in r[:10]] for r in rows[1:3]]
        sheets.append({
            'name': name,
            'dataRows': max(len(rows) - 1, 0),
            'cols': len(header),
            'header': header,
            'first': cells,
            'freeze': str(ws.freeze_panes),
            'filter': str(ws.auto_filter.ref),
        })
    ws0 = wb[wb.sheetnames[0]]
    h = ws0['A1']
    d = ws0['A2']
    style = {
        'headerFont': h.font.name,
        'headerSize': h.font.sz,
        'headerBold': bool(h.font.b),
        'headerFill': h.fill.fgColor.rgb,
        'dataFont': d.font.name,
        'dataSize': d.font.sz,
        'dataVAlign': d.alignment.vertical,
        'rowHeight': ws0.row_dimensions[2].height,
    }
    with zipfile.ZipFile(path) as zf:
        compression = {
            name: zf.getinfo(name).compress_type
            for name in zf.namelist()
            if name.startswith('xl/worksheets/')
        }
    print(json.dumps({'sheets': sheets, 'compression': compression, 'style': style}, ensure_ascii=False))


if __name__ == '__main__':
    main(sys.argv[1])