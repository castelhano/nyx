import ExcelJS from 'exceljs'
import type { SourceBoardRow } from './crew-sync.source'

// "Quadro atual": one tab per branch, named by its short name (VP Rod Parque → VP)
export function renderCrewBoard(branchNames: string[], rows: SourceBoardRow[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  for (const name of branchNames) {
    const ws = wb.addWorksheet(name.split(' ')[0], { views: [{ state: 'frozen', ySplit: 1 }] })
    ws.columns = [
      { header: 'Matrícula', key: 'code',      width: 12 },
      { header: 'Nome',      key: 'fullName',  width: 46 },
      { header: 'Período',   key: 'shiftCode', width: 10 },
      { header: 'Folga',     key: 'restCode',  width: 10 },
    ]
    ws.getRow(1).font = { bold: true }
    for (const r of rows) if (r.branchName === name) ws.addRow({ ...r, code: Number(r.code) })
    ws.autoFilter = 'A1:D1'
  }
  return wb
}
