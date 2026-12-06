import sharp from 'sharp';

import {imageProvider} from '../ai-operations/image-model.mjs';

export async function generateCopilotImage(model,prompt,signal) {
  const provider=imageProvider(model);
  if (!provider) throw Error('Image model unavailable');
  const native=model.split('/')[1];
  const openai=provider==='OpenAI';
  const response=await fetch(openai?'https://api.openai.com/v1/responses':
    'https://generativelanguage.googleapis.com/v1beta/models/'+native+':generateContent',{
    method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json',...(openai
      ? {Authorization:'Bearer '+process.env.OPENAI_API_KEY} : {'x-goog-api-key':process.env.GEMINI_API_KEY})},
    body:JSON.stringify(openai
      ? {model:native,input:prompt,store:false,tools:[{type:'image_generation',quality:'low'}],tool_choice:{type:'image_generation'}}
      : {contents:[{parts:[{text:prompt}]}],generationConfig:{responseModalities:['TEXT','IMAGE']}}),
  });
  if(!response.ok)throw Error('Image generation failed');
  const data=await response.json();
  const encoded=openai?data.output?.find(p=>p.type==='image_generation_call')?.result:
    data.candidates?.[0]?.content?.parts?.find(p=>p.inlineData?.mimeType?.startsWith('image/'))?.inlineData?.data;
  if(typeof encoded!=='string'||!encoded.length||encoded.length>16*1024*1024)throw Error('Image output unavailable');
  return sharp(Buffer.from(encoded,'base64'),{limitInputPixels:16_000_000}).png().toBuffer();
}
