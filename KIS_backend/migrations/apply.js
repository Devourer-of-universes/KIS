// Применение SQL-миграций безопасности к текущей БД.
// Использование: node migrations/apply.js
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

async function main() {
    const dir = __dirname;
    const files = fs.readdirSync(dir)
        .filter(f => /^\d+_.*\.sql$/.test(f))
        .sort();

    const client = new Client({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME
    });

    await client.connect();
    try {
        for (const file of files) {
            const sql = fs.readFileSync(path.join(dir, file), 'utf8');
            process.stdout.write(`Applying ${file} ... `);
            await client.query('BEGIN');
            try {
                await client.query(sql);
                await client.query('COMMIT');
                console.log('OK');
            } catch (error) {
                await client.query('ROLLBACK');
                console.log('FAILED');
                throw error;
            }
        }
        console.log('All migrations applied.');
    } finally {
        await client.end();
    }
}

main().catch(error => {
    console.error('Migration error:', error.message);
    process.exitCode = 1;
});
