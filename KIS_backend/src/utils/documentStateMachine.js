// =====================================================
// КОНЕЧНЫЙ АВТОМАТ СТАТУСОВ ДОКУМЕНТА
// =====================================================

const ALLOWED_TRANSITIONS = Object.freeze({
    draft: ['on_approval', 'cancelled', 'archived'],
    revision: ['on_approval', 'cancelled', 'archived'],
    on_approval: ['approved', 'signed', 'revision', 'cancelled'],
    approved: ['on_approval', 'signed', 'registered', 'archived', 'cancelled'],
    signed: ['on_approval', 'registered', 'archived', 'cancelled'],
    registered: ['archived'],
    archived: [],
    cancelled: ['draft']
});

const ALL_STATUSES = Object.keys(ALLOWED_TRANSITIONS);

function canTransition(from, to) {
    if (!ALLOWED_TRANSITIONS[from]) return false;
    return ALLOWED_TRANSITIONS[from].includes(to);
}

function assertTransition(from, to) {
    if (from === to) return;
    if (!canTransition(from, to)) {
        throw new Error(`Недопустимый переход статуса: "${from}" → "${to}"`);
    }
}

module.exports = { ALLOWED_TRANSITIONS, ALL_STATUSES, canTransition, assertTransition };
