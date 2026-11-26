// Small logo images for the Image to SVG tests, in Base64.

/** 64x48 PNG: a red (#dc1e1e) rectangle and a blue (#143cc8) circle with soft edges, on white. */
export const LOGO_ON_WHITE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAABtElEQVRo3u2YsYrCQBCG1+O0OyQhWihikQdQC8FGSGUhpNLSXizEFzBVfAGxEHtLrQQLq4CNYKE+QAoRLTQYxM4UXmFzxe0SIzujsH+7Oz/z7WTCzobu9zv5ZH1hJyAAsBMQANgJCADsBAQAdgICADuBV/VNW7DT6cCm6naLDwAjx/Ws5WU6dxeb68n1YlK4kPkpFyUtH1WksB+HEO02yrsC++PN6G0n1pm2Qddks5lOxiNsH5weGM2cbGXFyJ4QMrHO2cpqNHPeDqA7PDRM2+fmhml3h4c3AhjNnM5g91RIZ7Bj1AEUYH+8+T/7v2qY9v54wwcwesF/r7RYOADH9dhdy9bEOjuuhwlgLS88HOAApnOXhwMcwGJz5eEAB3D67wt+3QEOIObvbvOsAxxAIfPDwwEOoFyUeDjAAWj5KA8HOABFCuuaHDhc12QFtwcIIWYz+IxBiwUFSMYjfUMNENg3VNpkA32drpaUdj31VEi7nqqWFNoqwkDTqiX816FvqK1agrEBZ6SslpT1OMfuaV2T1+Mc4+wfQhvqH+L4KvEp+viXOQGALQGALQGALQGALQGArV/qOJxVZixSEwAAAABJRU5ErkJggg==';

/** 48x48 PNG: a blue (#143cc8) circle with soft edges, on a transparent background. */
export const LOGO_ON_CLEAR = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABoElEQVRo3u2ZMVLCQBSGPz2AUuQA0tOZIkWGhsozGC4iQ8WQi6BnoKJhtkiBHb0eIAV6AgsXC0c3bxOyT4f9+93//3ib5O0DoqKioqLOWRen3CzJqysgBSbAGBgBA+AA7IEtsAF2tcne/wxAkle3wAK481i2Bua1yZ7VAJK8ugFWQN5hGwNMa5O9BgVI8uoeeOzyA3xTUZvsqXeAJK8AlsDDCcMfVQKz2mTiBZctTPoKj9136bPAqwI9HJvfJD5OYgD7wL4ECH/UUPJg+xyhVcDwYj9RBex7fhcYACBt+k5IK7BQCC/ybayAbQ/elAAArl1th6QCqWL4Rn8JwEQZwOkvARgrAzj9JQAjZQCnvwRgoAzg9JcAHJQBnP4SgL0ygNNfArBVBnD6SwA2ygBOfwmARg8k9m8EsJ/xtVL4ddP0QtrMzZUAGn1FALalNYHDG8nIxedCMw0MIPITA9jrXREofCGdE3lNJexFu+w5fOkzH2ozVpn1CFHa/cX695O5NhUAvo7TkO5vJ8PnCMU7PJz7dPoHkOD/D0RFRUVFddIH+V96nZrneqQAAAAASUVORK5CYII=';

/** File contents for setInputFiles, from Base64. */
export const pngFile = (name, base64) => ({ name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
