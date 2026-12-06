import JSZip from 'jszip';
import sharp from 'sharp';

// Add DrawingML image parts to our freshly generated, macro-free workbook.
// Only internal ECharts SVG is accepted; no URLs or external relationships.
const relationships='http://schemas.openxmlformats.org/package/2006/relationships';
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing='http://schemas.openxmlformats.org/drawingml/2006';
export async function withChartImages(bytes,images) {
  if(!images.length)return bytes;
  const zip=await JSZip.loadAsync(bytes);
  let types=await zip.file('[Content_Types].xml').async('string');
  if(!types.includes('Extension="png"'))types=types.replace('</Types>','<Default Extension="png" ContentType="image/png"/></Types>');
  for(const {sheet,svg} of images){
    const name=`report${sheet}`,path=`xl/worksheets/sheet${sheet}.xml`;
    const xml=await zip.file(path).async('string');
    zip.file(path,xml.replace('</worksheet>','<drawing r:id="rIdReportImage"/></worksheet>'));
    zip.file(`xl/worksheets/_rels/sheet${sheet}.xml.rels`,`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${relationships}"><Relationship Id="rIdReportImage" Type="${office}/drawing" Target="../drawings/${name}.xml"/></Relationships>`);
    const png=await sharp(Buffer.from(svg)).flatten({background:'#ffffff'}).png().toBuffer();
    zip.file(`xl/media/${name}.png`,png);
    // The 1040×420 image begins at row 5; data starts at row 29.
    zip.file(`xl/drawings/${name}.xml`,`<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${office}"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="9906000" cy="4000500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${sheet}" name="Report chart ${sheet}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9906000" cy="4000500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`);
    zip.file(`xl/drawings/_rels/${name}.xml.rels`,`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${relationships}"><Relationship Id="rIdImage" Type="${office}/image" Target="../media/${name}.png"/></Relationships>`);
    types=types.replace('</Types>',`<Override PartName="/xl/drawings/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`);
  }
  zip.file('[Content_Types].xml',types);
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
