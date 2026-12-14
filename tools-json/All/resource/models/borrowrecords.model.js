const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const borrowrecordSchema = new Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    books: [
      {
        bookId: { type: mongoose.Schema.Types.ObjectId, ref: "Book" },
        quantity: { type: Number },
      },
    ],
    borrowDate: { type: Date, required: true },
  },
  { timestamps: true },
);

const Borrowrecord = mongoose.model("Borrowrecord", borrowrecordSchema);

module.exports = Borrowrecord;
