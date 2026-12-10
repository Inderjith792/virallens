export function chunkPages(pages:Array<{page:number;text:string}>,size=1100,overlap=160){
 const chunks:Array<{page:number;index:number;content:string}>=[];
 let index=0;
 for(const item of pages){
  const text=item.text.replace(/\\s+/g," ").trim();
  for(let start=0;start<text.length;start+=size-overlap){
   const content=text.slice(start,start+size).trim();
   if(content.length>40) chunks.push({page:item.page,index:index++,content});
   if(start+size>=text.length) break;
  }
 }
 return chunks;
}
