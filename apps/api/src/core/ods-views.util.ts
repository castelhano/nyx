import type { Workbook } from 'exceljs'
import JSZip from 'jszip'

const item = (name: string, type: string, value: string | number | boolean) =>
  `<config:config-item config:name="${name}" config:type="${type}">${value}</config:config-item>`
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

// LibreOffice keeps what is per sheet on screen (frozen panes, grid lines) in the document's view,
// and a headless conversion has none, so the .ods comes out without them. This writes them back from
// the workbook it was converted from. Page break lines are always hidden.
export async function restoreOdsViews(ods: Buffer, workbook: Workbook): Promise<Buffer> {
  const zip = await JSZip.loadAsync(ods)
  const settings = zip.file('settings.xml')
  if (!settings) return ods

  const sheets = workbook.worksheets.map(ws => {
    const view = ws.views[0]
    const x = view?.state === 'frozen' ? view.xSplit ?? 0 : 0
    const y = view?.state === 'frozen' ? view.ySplit ?? 0 : 0
    const grid = view?.showGridLines !== false
    return `<config:config-item-map-entry config:name="${escapeXml(ws.name)}">${[
      item('CursorPositionX', 'int', x), item('CursorPositionY', 'int', y),
      // 2 = frozen; 3 = the bottom right pane, 2 = the bottom left, the only one without a split
      item('HorizontalSplitMode', 'short', x ? 2 : 0), item('VerticalSplitMode', 'short', y ? 2 : 0),
      item('HorizontalSplitPosition', 'int', x), item('VerticalSplitPosition', 'int', y),
      item('ActiveSplitRange', 'short', x && y ? 3 : 2),
      item('PositionLeft', 'int', 0), item('PositionRight', 'int', x), item('PositionTop', 'int', 0), item('PositionBottom', 'int', y),
      item('ShowGrid', 'boolean', grid),
    ].join('')}</config:config-item-map-entry>`
  })
  const views = `<config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${[
    item('ViewId', 'string', 'view1'),
    `<config:config-item-map-named config:name="Tables">${sheets.join('')}</config:config-item-map-named>`,
    item('ActiveTable', 'string', escapeXml(workbook.worksheets[0].name)),
    item('ShowPageBreaks', 'boolean', false),
  ].join('')}</config:config-item-map-entry></config:config-item-map-indexed>`

  const xml = await settings.async('string')
  zip.file('settings.xml', xml.replace(/(<config:config-item-set config:name="ooo:view-settings">.*?)(<\/config:config-item-set>)/s, (_, open, close) => open + views + close))
  // the format asks for the mimetype uncompressed; it keeps its place as the first entry
  zip.file('mimetype', await zip.file('mimetype')!.async('string'), { compression: 'STORE' })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
