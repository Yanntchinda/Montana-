'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('authApp',Object.freeze({
  status:()=>ipcRenderer.invoke('auth:status'),
  login:(username,password)=>ipcRenderer.invoke('auth:login',username,password),
  logout:()=>ipcRenderer.invoke('auth:logout'),
  onLogout:callback=>{ if(typeof callback==='function') ipcRenderer.on('auth:closed',(_event,message)=>callback(message)); }
}));
