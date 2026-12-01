const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.env.PORT || 4173);
const html = () => fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

http
  .createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html());
  })
  .listen(port, () => console.log(`Support Desk running at http://localhost:${port}`));
