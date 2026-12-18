# Build a Kody site in a private GitHub repository

Put [kody-build.yml](./kody-build.yml) in `.github/workflows/` on the `main`
branch of a private builder repository you own. GitHub counts standard hosted
runner usage against the
[repository owner's included compute](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
Set a spending limit before trying it. Only trusted maintainers should have
write access to the builder repository.

1. Replace both `YOUR-ACCOUNT/SOURCE-MIRROR` entries with a read-only mirror of
   the site. It needs the same commit IDs as Kody Git. The example uses npm,
   `scripts.kody:build-assets` and `dist/`. Set the repository secret
   `MIRROR_READ_TOKEN` to a token with contents read on that mirror only. Set
   the repository Actions variable `KODY_CLI_VERSION` to a reviewed release with
   `package upload-build`.
2. Generate a dedicated RSA key pair outside the checkout. Save the private PEM
   as the builder repository secret `KODY_BUILD_PRIVATE_KEY`. Put the base64
   public key in [dispatch.js](./dispatch.js). The upload job decrypts the
   ticket on a separate runner. The job that runs the site's code gets only the
   encrypted ticket.
3. Set the repository in [dispatch.js](./dispatch.js), the site package ID in
   [can-build.js](./can-build.js) and the org name in
   [package.json](./package.json). Publish only those three files to Kody. Map
   `dispatch` to a Key for `api.github.com` with Actions write permission on the
   builder repository only. Restrict execution to trusted publishers who may
   spend the account's Actions allowance.
4. Follow
   [the provider setup](../../../guides/publish-large-packages.md#use-a-package-as-a-builder)
   to bind the reviewed commit to that one site. Test with a disposable site
   before using it for a live deployment.

Generate the keys in a private directory with OpenSSL.

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out builder.pem
openssl pkey -in builder.pem -pubout -outform DER | openssl base64 -A
```
