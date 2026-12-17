/* =====================================================
   ПАНЕЛЬ АДМИНИСТРАТОРА: ОБЩИЕ ШАБЛОНЫ
   Витрина общих шаблонов задач, документов и процессов.
   ===================================================== */
(function () {
    'use strict';

    function goToEditor(url) {
        window.location.href = url;
    }

    function bindCreateButtons() {
        const taskBtn = document.getElementById('adminCreateTaskTemplateOption');
        if (taskBtn) {
            taskBtn.addEventListener('click', () => {
                goToEditor('/html/tasks.html?newTemplate=1');
            });
        }

        const documentOption = document.getElementById('adminCreateDocumentTemplateOption');
        if (documentOption) {
            documentOption.addEventListener('click', () => {
                goToEditor('/html/docflow.html?tab=templates&new=1');
            });
        }

        const workflowOption = document.getElementById('adminCreateWorkflowTemplateOption');
        if (workflowOption) {
            workflowOption.addEventListener('click', () => {
                goToEditor('/html/docflow.html?tab=workflows&new=1');
            });
        }
    }

    function bindNavigation() {
        const navBtn = document.getElementById('nav-btn-templates');
        if (!navBtn) return;

        navBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (typeof window.openAdminSection === 'function') {
                window.openAdminSection('templates-section');
            }
            if (typeof window.setActiveNavButton === 'function') {
                window.setActiveNavButton(navBtn);
            }
            if (window.KisTemplates && typeof window.KisTemplates.load === 'function') {
                window.KisTemplates.load(false);
            }
        });
    }

    function bindTypeSelector() {
        const openBtn = document.getElementById('adminCreateTemplateBtn');
        if (!openBtn) return;
        openBtn.addEventListener('click', () => {
            if (typeof window.openModal === 'function') {
                window.openModal('adminTemplateTypeModal');
            }
        });
    }

    function bindSearch() {
        const input = document.getElementById('adminTemplatesSearch');
        if (!input) return;
        input.addEventListener('input', () => {
            if (window.KisTemplates && typeof window.KisTemplates.setQuery === 'function') {
                window.KisTemplates.setQuery(input.value);
            }
        });
    }

    function init() {
        bindNavigation();
        bindCreateButtons();
        bindTypeSelector();
        bindSearch();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
