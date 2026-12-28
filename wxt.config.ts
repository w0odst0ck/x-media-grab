import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'X Media Grab',
    description: 'Download images from posts you like on X.com.',
    permissions: ['downloads', 'storage', 'alarms', 'notifications', 'offscreen'],
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2/S5MS94a6CPHEYoEHfp5uy3syKjzxSrEPgO3XHmCThQ8IP7z5GvsQsW/LdSgpnh1P84ObvJuc/nHFAXDCr/lw1ug2cvc1OI5EXgGsKj4yIpiZMMWDd3yaQktev0CaYUsNkpt9KS9NrMG9LSORXVOW7jsg7Jx6ddWvhySTd1kmbJVrJq9FP2vnK8aoZi3xliBFnboE/fKMWrgaj8LJOItwjeP+YCQfjOU+zztNFW8FGF8xY2vW83qfkR8Nmp8SBEHSTuiS9V6/hHZOI+I9qNbhsjshjYciMmNJ6yHaGr66BYdjgzmoDYr8h1i6FFNLxe6bFcnMYzKChyt4HRGhOP6QIDAQAB',
    host_permissions: ['*://*.twimg.com/*'],
  },
});
