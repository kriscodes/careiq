'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useI18n } from '@/i18n/provider';
import type { TemplateField } from '@/lib/api/workflow';
import { DocumentTypeField, Field, type FormSectionProps, PatientField } from './FormField';

export function TemplateFields({
  fields,
  onFields,
  ...form
}: FormSectionProps & {
  fields: TemplateField[];
  onFields: Dispatch<SetStateAction<TemplateField[]>>;
}) {
  const { t } = useI18n();
  const input = { values: form.values, set: form.set };
  return (
    <>
      <Field name="title" label={t('workflow.text.templateTitle')} {...input} required />
      <DocumentTypeField {...form} />
      <Field
        name="content"
        label={t('workflow.text.documentText')}
        type="textarea"
        {...input}
        required
      />
      <div className="wf-field-editor">
        <h3>{t('workflow.text.documentFields')}</h3>
        {fields.map((item, index) => (
          <div className="wf-field-editor-row" key={item.key}>
            <div className="wf-form-grid">
              <label className="wf-field">
                {t('workflow.text.fieldLabel')}
                <input
                  aria-label={t('workflow.template.fieldLabel', { number: index + 1 })}
                  value={item.label}
                  required
                  maxLength={120}
                  onChange={(e) =>
                    onFields((current) =>
                      current.map((f, i) => (i === index ? { ...f, label: e.target.value } : f)),
                    )
                  }
                />
              </label>
              <label className="wf-field">
                {t('workflow.text.answerType')}
                <select
                  aria-label={t('workflow.template.fieldType', { number: index + 1 })}
                  value={item.type}
                  onChange={(e) =>
                    onFields((current) =>
                      current.map((f, i) =>
                        i === index
                          ? {
                              ...f,
                              type: e.target.value,
                              ...(e.target.value === 'select'
                                ? {
                                    options: [
                                      t('workflow.text.option1'),
                                      t('workflow.text.option2'),
                                    ],
                                  }
                                : {}),
                            }
                          : f,
                      ),
                    )
                  }
                >
                  {[
                    ['text', t('workflow.text.shortText')],
                    ['textarea', t('workflow.text.longText')],
                    ['date', t('workflow.text.date')],
                    ['checkbox', t('workflow.text.checkbox')],
                    ['select', t('workflow.text.choiceList')],
                    ['typed_signature', t('workflow.text.signature')],
                  ].map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {item.type === 'select' && (
              <label className="wf-field">
                {t('workflow.text.choicesOnePerLine')}
                <textarea
                  value={(item.options ?? []).join('\n')}
                  onChange={(e) =>
                    onFields((current) =>
                      current.map((f, i) =>
                        i === index ? { ...f, options: e.target.value.split('\n') } : f,
                      ),
                    )
                  }
                />
              </label>
            )}
            <div className="wf-actions">
              <label className="wf-checkbox">
                <input
                  type="checkbox"
                  checked={item.required === true}
                  onChange={(e) =>
                    onFields((current) =>
                      current.map((f, i) =>
                        i === index ? { ...f, required: e.target.checked } : f,
                      ),
                    )
                  }
                />
                {t('workflow.text.required')}
              </label>
              <button
                type="button"
                className="wf-link wf-danger"
                onClick={() => onFields((current) => current.filter((_, i) => i !== index))}
              >
                {t('workflow.text.removeField')}
              </button>
            </div>
          </div>
        ))}
        <button
          className="wf-button"
          type="button"
          onClick={() =>
            onFields((current) => [
              ...current,
              {
                key: `field_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
                label: '',
                type: 'text',
                required: true,
              },
            ])
          }
        >
          {t('workflow.text.addField')}
        </button>
      </div>
    </>
  );
}

/** One question for each field the published template asks for, except signatures. */
export function PreparationFields({
  fields,
  ...form
}: FormSectionProps & { fields: TemplateField[] }) {
  const { t } = useI18n();
  const { values, set } = form;
  const input = { values, set };
  return (
    <>
      <PatientField {...form} />
      {fields
        .filter((f) => !f.type?.includes('signature'))
        .map((f) =>
          f.type === 'checkbox' ? (
            <label className="wf-checkbox" key={f.key}>
              <input
                type="checkbox"
                required={f.required}
                checked={values[`answer_${f.key}`] === 'true'}
                onChange={(e) => set(`answer_${f.key}`, e.target.checked ? 'true' : 'false')}
              />
              {f.label}
            </label>
          ) : f.type === 'select' ? (
            <Field
              key={f.key}
              name={`answer_${f.key}`}
              label={f.label}
              {...input}
              required={f.required}
            >
              <option value="">{t('workflow.text.chooseAnAnswer')}</option>
              {(f.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Field>
          ) : (
            <Field
              key={f.key}
              name={`answer_${f.key}`}
              label={f.label}
              {...input}
              type={f.type === 'textarea' ? 'textarea' : f.type === 'date' ? 'date' : 'text'}
              required={f.required}
            />
          ),
        )}
    </>
  );
}
