import ELK from './vendor-elk.js';
import { arrangeGraph } from './graph-layout.js';
const engine=new ELK();
self.onmessage=async event=>{try{self.postMessage({document:await arrangeGraph(event.data.document,event.data.options,engine)});}catch(error){self.postMessage({error:error.message||'排版未完成'});}};
