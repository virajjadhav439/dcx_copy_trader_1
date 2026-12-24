import mongoose from "mongoose";

const SignalSchema = new mongoose.Schema(
  {
    telegramMsgId: { type: String, required: true, unique: true, index: true },
    replyToMsgId: { type: String, default: null },
    senderId: { type: String, default: null },
    messageDate: { type: Date, required: true },
    editDate: { type: Date, default: null },
    rawText: { type: String, required: true },
    messageType: { type: String, default: "UNKNOWN" },
    status: {
      type: String,
      enum: [
        "RECEIVED",
        "PARSED",
        "VALIDATED",
        "ENTRY_PENDING",
        "PARTIALLY_FILLED",
        "FILLED",
        "SL_TP_VERIFIED",
        "CLOSED",
        "CANCELLED",
        "REJECTED",
        "IGNORED",
      ],
      default: "RECEIVED",
    },
    rejectionReason: { type: String, default: null },
    parsed: { type: mongoose.Schema.Types.Mixed, default: null },
    offsetApplied: { type: Number, default: null },
    selectedTp: { type: Number, default: null },
    layerPlan: { type: mongoose.Schema.Types.Mixed, default: null },
    exchangeOrders: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { timestamps: true }
);

export const Signal = mongoose.models.Signal || mongoose.model("Signal", SignalSchema);
