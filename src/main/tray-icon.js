const path=require('node:path');
module.exports = function trayIcon(nativeImage) {
  return nativeImage.createFromPath(path.join(__dirname,'../../assets/icon.png')).resize({width:32,height:32});
};
