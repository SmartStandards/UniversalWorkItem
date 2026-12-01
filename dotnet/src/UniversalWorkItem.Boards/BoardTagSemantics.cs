using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Well-known meanings of a provider tag (configured per board, see <see cref="BoardTagSemantic"/>).
  /// </summary>
  public static class BoardTagSemantics {

    /// <summary>
    /// Default: the tag is a plain tag.
    /// </summary>
    public const string Tag = "Tag";

    /// <summary>
    /// The tag represents a 'ConcernArea' (value: the area path, default: '/' + tag).
    /// </summary>
    public const string ConcernArea = "ConcernArea";

    /// <summary>
    /// The tag represents a root state (value: 'New' | 'Suspended' | 'Working' | 'Done' | 'Discontinued').
    /// </summary>
    public const string State = "State";

    /// <summary>
    /// The tag represents a sub-state (value: 'Root.SubState', e.g. 'Working.Review'); the states become a tree.
    /// </summary>
    public const string SubState = "SubState";

    /// <summary>
    /// The tag marks a card as high priority (the tag stays visible, the card gets a priority marker).
    /// </summary>
    public const string HighPriorityIndicator = "HighPriorityIndicator";

    /// <summary>
    /// The tag marks a card as low priority (the tag stays visible, the card gets a priority marker).
    /// </summary>
    public const string LowPriorityIndicator = "LowPriorityIndicator";

    /// <summary>
    /// Name of the additional field which carries the priority marker ('High' | 'Low') of a card.
    /// </summary>
    public const string PriorityIndicatorFieldName = "PriorityIndicator";

    /// <summary>
    /// The well-known root states (in board order).
    /// </summary>
    public static readonly string[] RootStates = new string[] { "New", "Suspended", "Working", "Done", "Discontinued" };

    /// <summary>
    /// All supported semantics (in the order offered by the UI).
    /// </summary>
    public static readonly string[] All = new string[] {
      Tag, ConcernArea, State, SubState, HighPriorityIndicator, LowPriorityIndicator
    };

    /// <summary>
    /// Validates and normalizes the given entries: unknown semantics are rejected, plain 'Tag' entries and
    /// duplicates are removed, missing values get their defaults.
    /// </summary>
    public static BoardTagSemantic[] Normalize(BoardTagSemantic[] entries) {

      List<BoardTagSemantic> result = new List<BoardTagSemantic>();

      if (entries == null) {
        return result.ToArray();
      }

      foreach (BoardTagSemantic entry in entries) {

        if (entry == null || string.IsNullOrWhiteSpace(entry.Tag)) {
          continue;
        }

        string tag = entry.Tag.Trim();
        string semantic = NormalizeSemantic(entry.Semantic);

        if (semantic == Tag) {
          continue;
        }

        bool isDuplicate = result.Any(
          (existing) => string.Equals(existing.Tag, tag, StringComparison.OrdinalIgnoreCase)
        );

        if (isDuplicate) {
          throw new ArgumentException("The tag '" + tag + "' has more than one meaning.");
        }

        result.Add(new BoardTagSemantic(tag, semantic, NormalizeValue(tag, semantic, entry.Value)));
      }

      return result.ToArray();
    }

    /// <summary>
    /// Returns the well-known spelling of the given semantic (empty = 'Tag'); throws for unknown semantics.
    /// </summary>
    public static string NormalizeSemantic(string semantic) {

      if (string.IsNullOrWhiteSpace(semantic)) {
        return Tag;
      }

      foreach (string known in All) {

        if (string.Equals(known, semantic.Trim(), StringComparison.OrdinalIgnoreCase)) {
          return known;
        }

      }

      throw new ArgumentException("Unknown tag meaning '" + semantic + "' (known: " + string.Join(", ", All) + ").");
    }

    private static string NormalizeValue(string tag, string semantic, string value) {

      string trimmed = string.Empty;

      if (value != null) {
        trimmed = value.Trim();
      }

      if (semantic == ConcernArea) {

        if (trimmed.Length == 0) {
          trimmed = tag;
        }

        return "/" + string.Join("/", trimmed.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries));
      }

      if (semantic == State) {

        string rootState = FindRootState(trimmed);

        if (rootState == null) {
          throw new ArgumentException("The tag '" + tag + "' must be mapped to one of the root states: " + string.Join(", ", RootStates) + ".");
        }

        return rootState;
      }

      if (semantic == SubState) {

        int separatorIndex = trimmed.IndexOf('.');

        if (separatorIndex <= 0 || separatorIndex == trimmed.Length - 1) {
          throw new ArgumentException("The tag '" + tag + "' must be mapped to a sub-state like 'Working." + tag + "'.");
        }

        string rootState = FindRootState(trimmed.Substring(0, separatorIndex));

        if (rootState == null) {
          throw new ArgumentException("The sub-state of the tag '" + tag + "' must start with one of the root states: " + string.Join(", ", RootStates) + ".");
        }

        return rootState + trimmed.Substring(separatorIndex);
      }

      return string.Empty;
    }

    /// <summary>
    /// Returns the well-known spelling of a root state (null = no root state).
    /// </summary>
    public static string FindRootState(string value) {

      if (value == null) {
        return null;
      }

      foreach (string rootState in RootStates) {

        if (string.Equals(rootState, value.Trim(), StringComparison.OrdinalIgnoreCase)) {
          return rootState;
        }

      }

      return null;
    }

  }

  /// <summary>
  /// The meaning of one provider tag on a board (e.g. the tag 'review' means the sub-state 'Working.Review').
  /// </summary>
  public class BoardTagSemantic {

    private string _Tag = string.Empty;
    private string _Semantic = BoardTagSemantics.Tag;
    private string _Value = string.Empty;

    public BoardTagSemantic() {
    }

    public BoardTagSemantic(string tag, string semantic, string value) {
      _Tag = tag;
      _Semantic = semantic;
      _Value = value;
    }

    /// <summary>
    /// The tag as delivered by the provider (matched case-insensitive).
    /// </summary>
    public string Tag {
      get {
        return _Tag;
      }
      set {
        _Tag = value;
      }
    }

    /// <summary>
    /// One of the <see cref="BoardTagSemantics"/> constants.
    /// </summary>
    public string Semantic {
      get {
        return _Semantic;
      }
      set {
        _Semantic = value;
      }
    }

    /// <summary>
    /// ConcernArea: the area path; State: the root state; SubState: 'Root.SubState'; otherwise empty.
    /// </summary>
    public string Value {
      get {
        return _Value;
      }
      set {
        _Value = value;
      }
    }

  }

}
