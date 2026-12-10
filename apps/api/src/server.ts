import express,{type Request,type Response,type NextFunction} from "express";
import cors from "cors";import helmet from "helmet";import morgan from "morgan";import multer from "multer";import pdf from "pdf-parse";import {createHash,randomUUID} from "node:crypto";
import {createClient,type SupabaseClient} from "@supabase/supabase-js";import {chatRequestSchema} from "@virallens/shared";
import {embedText,answerFromEvidence} from "./services/ai.js";import {chunkPages} from "./services/chunk.js";
type UserRequest=Request&{supabase?:SupabaseClient;userId?:string};
const bucket=process.env.SUPABASE_STORAGE_BUCKET??"documents";
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:1},fileFilter:(_req,file,cb)=>cb(null,file.mimetype==="application/pdf"||file.originalname.toLowerCase().endsWith(".pdf"))});
function clientFor(token:string){const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_ANON_KEY;if(!url||!key)throw new Error("Supabase environment is not configured");return createClient(url,key,{global:{headers:{Authorization:`Bearer ${token}`}},auth:{persistSession:false,autoRefreshToken:false}});}
async function auth(req:UserRequest,res:Response,next:NextFunction){try{const token=req.headers.authorization?.replace(/^Bearer\\s+/i,"");if(!token)return res.status(401).json({error:{code:"AUTH_REQUIRED",message:"Sign in to continue."}});const supabase=clientFor(token),{data,error}=await supabase.auth.getUser(token);if(error||!data.user)return res.status(401).json({error:{code:"INVALID_SESSION",message:"Your session is invalid or expired."}});req.supabase=supabase;req.userId=data.user.id;next();}catch(e){next(e);}}
export function createApp(){
 const app=express();app.disable("x-powered-by");app.use(helmet());app.use(cors({origin:(process.env.WEB_URL??"http://localhost:3000").split(","),credentials:true}));app.use(express.json({limit:"1mb"}));app.use(morgan("tiny"));
 app.get("/health",(_req,res)=>res.json({status:"ok",service:"virallens-api"}));
 app.get("/api/documents",auth,async(req:UserRequest,res,next)=>{try{const{data,error}=await req.supabase!.from("documents").select("id,name,mime_type,status,active_version,created_at,updated_at").order("created_at",{ascending:false});if(error)throw error;res.json({documents:data??[]});}catch(e){next(e);}});
 app.post("/api/documents",auth,upload.single("file"),async(req:UserRequest,res,next)=>{let storageKey:string|undefined,documentId:string|undefined;try{
  if(!req.file)return res.status(400).json({error:{code:"PDF_REQUIRED",message:"Choose a PDF file."}});
  const supabase=req.supabase!,owner=req.userId!,name=req.file.originalname.replace(/[\\\\/]/g,"_").slice(0,180);
  documentId=randomUUID();const versionId=randomUUID();storageKey=`${owner}/${documentId}/v1.pdf`;
  const{error:storeError}=await supabase.storage.from(bucket).upload(storageKey,req.file.buffer,{contentType:"application/pdf",upsert:false});if(storeError)throw storeError;
  const parsed=await pdf(req.file.buffer);const pages=parsed.text.split("\\f").map((text:string,i:number)=>({page:i+1,text})).filter((p:any)=>p.text.trim());
  if(!pages.length)throw new Error("No extractable text found. Scanned PDFs require OCR and are not supported yet.");
  const{error:docError}=await supabase.from("documents").insert({id:documentId,owner_id:owner,name,mime_type:"application/pdf",storage_key:storageKey,status:"processing",active_version:null});if(docError)throw docError;
  const{error:verError}=await supabase.from("document_versions").insert({id:versionId,document_id:documentId,version:1,storage_key:storageKey,sha256:createHash("sha256").update(req.file.buffer).digest("hex"),status:"processing",page_count:pages.length});if(verError)throw verError;
  const chunks=chunkPages(pages);if(!chunks.length)throw new Error("PDF text was too short to index");
  const rows=[];for(const c of chunks){const embedding=await embedText(c.content);rows.push({document_id:documentId,version_id:versionId,owner_id:owner,page_number:c.page,chunk_index:c.index,content:c.content,embedding});}
  const{error:chunkError}=await supabase.from("document_chunks").insert(rows);if(chunkError)throw chunkError;
  const{error:readyError}=await supabase.from("document_versions").update({status:"ready"}).eq("id",versionId);if(readyError)throw readyError;
  const{error:activateError}=await supabase.from("documents").update({status:"ready",active_version:1}).eq("id",documentId);if(activateError)throw activateError;
  res.status(201).json({document:{id:documentId,name,status:"ready",active_version:1},pages:pages.length,chunks:rows.length});
 }catch(e){if(storageKey&&req.supabase){await req.supabase.storage.from(bucket).remove([storageKey]);if(documentId)await req.supabase.from("documents").delete().eq("id",documentId);}next(e);}});
 app.post("/api/documents/:id/versions",auth,upload.single("file"),async(req:UserRequest,res,next)=>{let key:string|undefined;try{
  if(!req.file)return res.status(400).json({error:{code:"PDF_REQUIRED",message:"Choose a PDF file."}});
  const supabase=req.supabase!,owner=req.userId!,id=req.params.id;
  const{data:doc,error:docError}=await supabase.from("documents").select("id,name").eq("id",id).single();
  if(docError||!doc)return res.status(404).json({error:{code:"NOT_FOUND",message:"Document not found."}});
  const{data:versions,error:versionsError}=await supabase.from("document_versions").select("version").eq("document_id",id).order("version",{ascending:false}).limit(1);
  if(versionsError)throw versionsError;
  const version=(versions?.[0]?.version??0)+1,versionId=randomUUID();key=`${owner}/${id}/v${version}.pdf`;
  const{error:storeError}=await supabase.storage.from(bucket).upload(key,req.file.buffer,{contentType:"application/pdf",upsert:false});if(storeError)throw storeError;
  const parsed=await pdf(req.file.buffer),pages=parsed.text.split("\\f").map((text:string,i:number)=>({page:i+1,text})).filter((p:any)=>p.text.trim());
  if(!pages.length)throw new Error("No extractable text found. Scanned PDFs require OCR and are not supported yet.");
  const{error:insertError}=await supabase.from("document_versions").insert({id:versionId,document_id:id,version,storage_key:key,sha256:createHash("sha256").update(req.file.buffer).digest("hex"),status:"processing",page_count:pages.length});if(insertError)throw insertError;
  const chunks=chunkPages(pages);if(!chunks.length)throw new Error("PDF text was too short to index");
  const rows=[];for(const c of chunks){const embedding=await embedText(c.content,"RETRIEVAL_DOCUMENT");rows.push({document_id:id,version_id:versionId,owner_id:owner,page_number:c.page,chunk_index:c.index,content:c.content,embedding});}
  const{error:chunkError}=await supabase.from("document_chunks").insert(rows);if(chunkError)throw chunkError;
  const{error:readyError}=await supabase.from("document_versions").update({status:"ready"}).eq("id",versionId);if(readyError)throw readyError;
  const{error:activateError}=await supabase.rpc("activate_document_version",{target_document_id:id,target_version:version});if(activateError)throw activateError;
  res.status(201).json({documentId:id,version,pages:pages.length,chunks:rows.length,status:"ready"});
 }catch(e){if(key&&req.supabase)await req.supabase.storage.from(bucket).remove([key]);next(e);}});
 app.post("/api/chat",auth,async(req:UserRequest,res,next)=>{try{const parsed=chatRequestSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:{code:"INVALID_REQUEST",message:"Provide a valid question and document selection."}});const vector=await embedText(parsed.data.question,"RETRIEVAL_QUERY");const{data,error}=await req.supabase!.rpc("match_document_chunks",{query_embedding:vector,match_count:8,filter_document_ids:parsed.data.documentIds??null});if(error)throw error;const evidence=(data??[]).map((r:any)=>({content:r.content,page_number:r.page_number,document_name:r.document_name,chunk_id:r.chunk_id,document_id:r.document_id,version:r.version}));res.json(await answerFromEvidence(parsed.data.question,evidence));}catch(e){next(e);}});
 app.delete("/api/documents/:id",auth,async(req:UserRequest,res,next)=>{try{const supabase=req.supabase!,id=req.params.id;const{data:doc,error}=await supabase.from("documents").select("id,storage_key").eq("id",id).single();if(error||!doc)return res.status(404).json({error:{code:"NOT_FOUND",message:"Document not found."}});const{data:versions,error:versionError}=await supabase.from("document_versions").select("storage_key").eq("document_id",id);if(versionError)throw versionError;const keys=[doc.storage_key,...(versions??[]).map((v:any)=>v.storage_key)];const{error:removeError}=await supabase.storage.from(bucket).remove([...new Set(keys)]);if(removeError)throw removeError;const{error:deleteError}=await supabase.from("documents").delete().eq("id",id);if(deleteError)throw deleteError;res.status(204).end();}catch(e){next(e);}});
 app.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>{console.error(err);const message=err instanceof Error?err.message:"Unexpected server error";res.status(500).json({error:{code:"SERVER_ERROR",message:process.env.NODE_ENV==="production"?"The request could not be completed.":message}});});return app;
}
