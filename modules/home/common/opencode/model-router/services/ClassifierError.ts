import { Schema } from "effect"

export class ClassifierUnavailable extends Schema.TaggedError<ClassifierUnavailable>()("ClassifierUnavailable", {
  message: Schema.String,
}) {}

export class ClassifierTimeout extends Schema.TaggedError<ClassifierTimeout>()("ClassifierTimeout", {
  budgetMs: Schema.Number,
}) {}

export class ClassifierInvalidAnswer extends Schema.TaggedError<ClassifierInvalidAnswer>()("ClassifierInvalidAnswer", {
  message: Schema.String,
}) {}

export type ClassifierError = ClassifierUnavailable | ClassifierTimeout | ClassifierInvalidAnswer
