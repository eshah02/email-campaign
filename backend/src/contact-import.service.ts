import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Database } from './database';
import { importEmail, parseImportFile } from './import-file';

type Entry = { rowNumber: number; email?: string; values?: Record<string, string>; error?: string; duplicate?: boolean };
const fields: Record<string, number> = { email: 254, firstName: 100, lastName: 100, company: 160, phone: 40, country: 100, source: 100 };
const reportSelect = { id:true, workspaceId:true, filename:true, mode:true, state:true, total:true, processed:true, accepted:true, duplicates:true, invalid:true, skipped:true, updated:true, createdAt:true, completedAt:true, errors:{orderBy:{rowNumber:'asc' as const},take:100} };

@Injectable()
export class ContactImportService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(private readonly db: Database) {}
  onModuleInit() { this.timer = setInterval(() => { void this.tick(); }, 750); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async upload(workspaceId: string, body: any) {
    const parsed = await parseImportFile(body?.filename, body?.file);
    const job = await this.db.contactImportJob.create({ data: { workspaceId, filename: body.filename, mode:'skip', state:'draft', total:parsed.rows.length, headers:parsed.headers, payload:parsed.rows }, select:{id:true} });
    return { id:job.id, filename:body.filename, headers:parsed.headers, total:parsed.rows.length, rows:parsed.rows.slice(0,5) };
  }

  async preview(workspaceId: string, id: string, body: any) {
    const job = await this.db.contactImportJob.findFirst({where:{id,workspaceId,state:{in:['draft','ready']}}});
    if (!job) throw new BadRequestException('Upload is unavailable or already started');
    // Once mapped, retain the original rows so mappings can be changed safely.
    const stored = job.payload as any;
    const rows: string[][] = Array.isArray(stored) ? stored : stored.rows;
    const headers = job.headers as string[];
    const mapping = body?.mapping;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || !mapping.email || Object.keys(mapping).some(key => !Object.hasOwn(fields,key)) || Object.values(mapping).some(value => typeof value !== 'string' || !headers.includes(value))) throw new BadRequestException('Invalid column mapping');
    if (!['skip','update'].includes(body?.mode)) throw new BadRequestException('Invalid import mode');
    const entries: Entry[] = [], seen = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const entry: Entry = {rowNumber:i+2};
      try {
        const values: Record<string,string> = {};
        for (const [field, header] of Object.entries(mapping)) {
          const value = rows[i][headers.indexOf(header as string)]?.trim() || '';
          if (value.length > fields[field]) throw new Error(`${field} exceeds ${fields[field]} characters`);
          values[field] = value;
        }
        entry.email = importEmail(values.email);
        entry.duplicate = seen.has(entry.email);
        seen.add(entry.email);
        delete values.email; entry.values = values;
      } catch (error) { entry.error = error instanceof Error ? error.message : 'Invalid row'; }
      entries.push(entry);
    }
    const existing = new Set<string>();
    const emails = [...seen];
    for (let i=0;i<emails.length;i+=500) {
      const contacts = await this.db.contact.findMany({where:{workspaceId,normalizedEmail:{in:emails.slice(i,i+500)}},select:{normalizedEmail:true}});
      contacts.forEach(contact => existing.add(contact.normalizedEmail));
    }
    let accepted=0,duplicates=0,invalid=0,skipped=0,updated=0;
    for (const entry of entries) {
      if (entry.error) invalid++;
      else if (entry.duplicate) { duplicates++; skipped++; }
      else if (existing.has(entry.email!)) { duplicates++; if(body.mode==='update') updated++; else skipped++; }
      else accepted++;
    }
    await this.db.contactImportJob.updateMany({where:{id,workspaceId,state:{in:['draft','ready']}},data:{state:'ready',mode:body.mode,mapping,payload:{rows,entries} as unknown as Prisma.InputJsonValue}});
    return {id,total:entries.length,accepted,duplicates,invalid,skipped,updated,errors:entries.filter(e=>e.error || e.duplicate).slice(0,100).map(e=>({rowNumber:e.rowNumber,email:e.email,message:e.error || 'Duplicate in file'}))};
  }

  async start(workspaceId: string, id: string) {
    const result = await this.db.contactImportJob.updateMany({where:{id,workspaceId,state:'ready'},data:{state:'processing'}});
    if (!result.count) throw new BadRequestException('Preview the import before confirming; an import can only start once');
    return this.report(workspaceId,id);
  }
  async report(workspaceId: string, id: string) {
    const job = await this.db.contactImportJob.findFirst({where:{id,workspaceId},select:reportSelect});
    if (!job) throw new BadRequestException('Import not found');
    return job;
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    let jobId: string | undefined;
    try {
      const next = await this.db.contactImportJob.findFirst({where:{state:'processing',payload:{not:Prisma.DbNull}},select:{id:true},orderBy:{createdAt:'asc'}});
      if (!next) return;
      jobId = next.id;
      await this.db.$transaction(async tx => {
        const lock = await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtext(${next.id})) AS locked`;
        if (!lock[0].locked) return;
        const job = await tx.contactImportJob.findUniqueOrThrow({where:{id:next.id}});
        if (job.state !== 'processing') return;
        const entries = (job.payload as unknown as {entries:Entry[]}).entries;
        const counters = {accepted:job.accepted,duplicates:job.duplicates,invalid:job.invalid,skipped:job.skipped,updated:job.updated};
        for (const entry of entries.slice(job.processed,job.processed+100)) {
          if (entry.error || entry.duplicate) {
            if (entry.error) counters.invalid++; else { counters.duplicates++; counters.skipped++; }
            await tx.contactImportError.create({data:{workspaceId:job.workspaceId,jobId:job.id,rowNumber:entry.rowNumber,email:entry.email,message:entry.error || 'Duplicate in file'}});
            continue;
          }
          const email = entry.email!, workspaceId = job.workspaceId;
          const current = await tx.contact.findUnique({where:{workspaceId_normalizedEmail_ownerKey:{workspaceId,normalizedEmail:email,ownerKey:''}}});
          if (current) {
            counters.duplicates++;
            if (job.mode === 'skip') { counters.skipped++; continue; }
            const values = Object.fromEntries(Object.entries(entry.values!).filter(([,v])=>v));
            await tx.contact.update({where:{id:current.id},data:values});
            counters.updated++;
          } else {
            const suppression = await tx.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
            const status = !suppression ? 'PENDING' : suppression.reason==='complaint' ? 'COMPLAINED' : suppression.reason==='hard_bounce' ? 'BOUNCED' : 'UNSUBSCRIBED';
            await tx.contact.create({data:{workspaceId,email,normalizedEmail:email,...entry.values,source:entry.values?.source || 'import',status}});
            counters.accepted++;
          }
        }
        const processed = Math.min(job.processed+100,job.total), done = processed===job.total;
        await tx.contactImportJob.update({where:{id:job.id},data:{...counters,processed,...(done ? {state:'completed',completedAt:new Date(),payload:Prisma.DbNull} : {})}});
      },{isolationLevel:'Serializable',timeout:30000});
    } catch (error) {
      // Serializable conflicts retry the entire uncommitted batch on the next tick.
      if (jobId && !(error instanceof Prisma.PrismaClientKnownRequestError && ['P2034','P2002'].includes(error.code))) {
        const failed=await this.db.contactImportJob.findUnique({where:{id:jobId},select:{workspaceId:true,processed:true}}).catch(()=>null);
        if(failed) await this.db.contactImportError.create({data:{workspaceId:failed.workspaceId,jobId,rowNumber:failed.processed+2,message:'Processing stopped. Completed batches are saved; inspect your file before importing again.'}}).catch(()=>{});
        await this.db.contactImportJob.updateMany({where:{id:jobId,state:'processing'},data:{state:'failed',completedAt:new Date()}}).catch(()=>{});
      }
    } finally { this.running = false; }
  }
}
