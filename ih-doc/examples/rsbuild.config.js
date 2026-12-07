const ihWARP = require('@inebhedj/ih-warp');
/* other codes */

module.exports = {
  /* rsbuild configuration settings... */
  tools: {
    rspack: (config) => {
      config.plugins.push(new ihWARP({ assetPaths: ['./src/assets'] }));
      return config;
    }
  }
  /* other configuration settings... */
};
