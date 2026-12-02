'use strict';
// À exécuter dans un environnement d'administration sûr, jamais côté client.
const {createClient}=require('@libsql/client');const {randomUUID}=require('node:crypto');const readline=require('node:readline');const {hashPassword}=require('./security.cjs');
async function passwordPrompt() {
 if(!process.stdin.isTTY) throw Error('Un terminal interactif est requis pour saisir le mot de passe.');
 return new Promise(resolve=>{const rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});rl.stdoutMuted=true;rl._writeToOutput=function(s){if(!this.stdoutMuted)this.output.write(s)};process.stdout.write('Mot de passe (12 caractères minimum) : ');rl.question('',answer=>{rl.close();process.stdout.write('\n');resolve(answer)});});
}
async function main(){
 const [action,username]=process.argv.slice(2);
 if(!['create','disable','enable','reset-device'].includes(action)||!/^[a-zA-Z0-9._@-]{3,100}$/.test(username||'')) throw Error('Usage: node admin.cjs create|disable|enable|reset-device IDENTIFIANT');
 const {TURSO_DATABASE_URL:url,TURSO_AUTH_TOKEN:authToken}=process.env;if(!url||!authToken)throw Error('Configuration Turso manquante');
 const db=createClient({url,authToken});try{
  if(action==='create'){const password=await passwordPrompt();const hash=await hashPassword(password);await db.execute({sql:'INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)',args:[randomUUID(),username,hash,Date.now()]});console.log('Compte créé.');}
  else {
   const tx=await db.transaction('write');try{
    const update=action==='reset-device'?'device_key=NULL':`disabled=${action==='disable'?1:0}`;
    const r=await tx.execute({sql:`UPDATE users SET ${update} WHERE username=? COLLATE NOCASE RETURNING id`,args:[username]});if(!r.rows.length)throw Error('Compte introuvable');
    if(action==='reset-device'||action==='disable')await tx.execute({sql:'UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL',args:[Date.now(),r.rows[0].id]});
    await tx.commit();console.log('Compte mis à jour ; les sessions sont révoquées si nécessaire.');
   }catch(e){await tx.rollback();throw e;}
  }
 }finally{db.close()}
}
main().catch(e=>{console.error(e.message);process.exit(1)});
