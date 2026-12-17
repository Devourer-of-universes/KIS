// Минимальный CSV-экспорт для админских выгрузок.
// Excel корректно открывает UTF-8 с BOM и разделителем «;».

function csvCell(value) {
    if (value === null || value === undefined) return '';
    const text = String(value)
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
    return `"${text.replace(/"/g, '""')}"`;
}

function buildCsv(columns, rows) {
    const header = columns.map(column => csvCell(column.title)).join(';');
    const body = rows.map(row => columns.map(column => {
        const value = typeof column.value === 'function' ? column.value(row) : row[column.key];
        return csvCell(value);
    }).join(';'));
    return '\uFEFF' + [header, ...body].join('\r\n') + '\r\n';
}

function sendCsv(res, filename, columns, rows) {
    const csv = buildCsv(columns, rows);
    const safeName = String(filename || 'export.csv').replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
}

module.exports = { buildCsv, sendCsv };
