const fs = require('fs');
const http = require('http');
const path = require('path');

const filePath = path.resolve(__dirname, 'sample.csv');
const fileName = path.basename(filePath);
const fileData = fs.readFileSync(filePath);

const boundary = '----NodeMultipartFormBoundary' + Date.now();
const crlf = '\r\n';

const pre = Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="file"; filename="${fileName}"${crlf}Content-Type: text/csv${crlf}${crlf}`);
const post = Buffer.from(`${crlf}--${boundary}--${crlf}`);

const body = Buffer.concat([pre, fileData, post]);

const options = {
  hostname: 'localhost',
  port: 3000,
  path: '/upload',
  method: 'POST',
  headers: {
    'Content-Type': 'multipart/form-data; boundary=' + boundary,
    'Content-Length': body.length
  }
};

const req = http.request(options, (res) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => {
    const resp = Buffer.concat(chunks).toString('utf8');
    console.log(resp);
    fs.writeFileSync(path.join(__dirname, 'response.json'), resp);
  });
});

req.on('error', (e) => console.error('Request error', e));
req.write(body);
req.end();
