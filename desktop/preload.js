// Ponte com o site: os lembretes de estudo viram notificações do computador.
// O site usa o mesmo nome da ponte do app Android (window.QAPAndroid).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('QAPAndroid', {
  setLembretes: json => ipcRenderer.send('qap:lembretes', String(json || '[]')),
  pedirPermissao: () => {},
  permitido: () => true,
  versao: () => ipcRenderer.sendSync('qap:versao'),
  plataforma: () => (process.platform === 'win32' ? 'windows' : 'linux'),
  testar: (titulo, texto) => ipcRenderer.send('qap:testar', String(titulo || 'QAP PRF'), String(texto || '')),
});
