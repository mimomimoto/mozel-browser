// What is typed into fields that every task shares (the review's commit message, a pull request's words): each task's
// own, kept while another task is shown.

interface Field {
  value: string;
}

export class FieldsOf {
  private readonly fields: readonly Field[];
  /** The words of the tasks not in the fields now. */
  private readonly kept = new Map<string, string[]>();
  private taskId: string | null = null;

  constructor(...fields: Field[]) {
    this.fields = fields;
  }

  /** From here on the fields are this task's, with what was typed for it, or empty. */
  show(taskId: string): void {
    if (taskId === this.taskId) return;
    if (this.taskId !== null) this.kept.set(this.taskId, this.fields.map((field) => field.value));
    const words = this.kept.get(taskId);
    this.kept.delete(taskId);
    this.taskId = taskId;
    this.fields.forEach((field, index) => (field.value = words?.[index] ?? ''));
  }

  /** This task's words went where they were for: it begins anew. */
  done(taskId: string): void {
    this.kept.delete(taskId);
    if (taskId === this.taskId) for (const field of this.fields) field.value = '';
  }
}
