using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The kinds of display override operations.
  /// </summary>
  public enum DisplayOverrideOperation {

    /// <summary>'Field=Value;' / 'Field=;' - show the value instead of the source value (empty = hide).</summary>
    SetScalar = 0,

    /// <summary>'TAGs+X' - add a tag to the displayed tag set.</summary>
    AddTag = 1,

    /// <summary>'TAGs-X' - remove a tag from the displayed tag set.</summary>
    RemoveTag = 2,

    /// <summary>'TAGs=X,Y' - replace the displayed tag set completely.</summary>
    ReplaceTags = 3

  }

  /// <summary>
  /// One operation of a display override.
  /// </summary>
  public class DisplayOverrideInstruction {

    private readonly string _FieldName;
    private readonly DisplayOverrideOperation _Operation;
    private readonly string[] _Values;

    public DisplayOverrideInstruction(string fieldName, DisplayOverrideOperation operation, string[] values) {

      _FieldName = fieldName;
      _Operation = operation;

      if (values == null) {
        _Values = new string[0];
      }
      else {
        _Values = values.ToArray();
      }

    }

    /// <summary>
    /// The overridden field ('Tags' for all tag operations).
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
    }

    public DisplayOverrideOperation Operation {
      get {
        return _Operation;
      }
    }

    /// <summary>
    /// The value(s) of the operation (one element for scalar / add / remove, n elements for replace).
    /// </summary>
    public string[] Values {
      get {
        return _Values.ToArray();
      }
    }

    /// <summary>
    /// True, if the instruction addresses the tag set.
    /// </summary>
    public bool IsTagInstruction {
      get {
        return _Operation != DisplayOverrideOperation.SetScalar;
      }
    }

  }

  /// <summary>
  /// The display override of a routing row (see doc/epics/epic-origin-routing.md, section 6.5). It only changes the
  /// OUTBOUND representation of the matched cards and must never be written back into a source.
  /// </summary>
  /// <remarks>
  /// Syntax (instructions separated by ';'):
  ///   * 'Field=Value'  show 'Value' instead of the source value
  ///   * 'Field='       hide the field value (empty)
  ///   * 'TAGs+X'       add tag X to the displayed tag set
  ///   * 'TAGs-X'       remove tag X from the displayed tag set
  ///   * 'TAGs=X,Y'     replace the displayed tag set completely
  /// Operations for the tag set can be chained without separator ('TAGs-Public+GitHub'); within such a chain
  /// '+' and '-' always start a new operation. There is no singular 'TAG' in overrides.
  ///
  /// Protection against writing override values back (P1-P6): <see cref="Revert"/> restores the overridden fields
  /// from the ORIGINAL source values (captured via <see cref="CaptureOriginalValues"/>); the tag set is merged by
  /// delta (P2), scalar overlay fields are read-only (P3, see <see cref="GetReadOnlyViolations"/>).
  /// </remarks>
  public class DisplayOverride {

    private const string _TagsFieldName = "Tags";

    private readonly DisplayOverrideInstruction[] _Instructions;

    private DisplayOverride(DisplayOverrideInstruction[] instructions) {
      _Instructions = instructions;
    }

    /// <summary>
    /// The parsed instructions (in order of appearance).
    /// </summary>
    public DisplayOverrideInstruction[] Instructions {
      get {
        return _Instructions.ToArray();
      }
    }

    /// <summary>
    /// True, if there is no instruction.
    /// </summary>
    public bool IsEmpty {
      get {
        return _Instructions.Length == 0;
      }
    }

    /// <summary>
    /// The names of all overridden fields (distinct, case-insensitive).
    /// </summary>
    public string[] OverriddenFieldNames {
      get {
        return _Instructions.Select((instruction) => instruction.FieldName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
      }
    }

    /// <summary>
    /// The names of the overridden SCALAR fields (read-only on the board, P3).
    /// </summary>
    public string[] ReadOnlyFieldNames {
      get {
        return _Instructions.Where(
          (instruction) => !instruction.IsTagInstruction
        ).Select((instruction) => instruction.FieldName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
      }
    }

    #region " Parsing "

    /// <summary>
    /// Parses the override instructions. Throws an ArgumentException with a user-readable message for invalid syntax.
    /// </summary>
    public static DisplayOverride Parse(string displayOverride) {

      List<DisplayOverrideInstruction> instructions = new List<DisplayOverrideInstruction>();

      if (string.IsNullOrWhiteSpace(displayOverride)) {
        return new DisplayOverride(instructions.ToArray());
      }

      foreach (string part in displayOverride.Split(';')) {

        string trimmed = part.Trim();

        if (trimmed.Length == 0) {
          continue;
        }

        if (StartsWithTagsOperation(trimmed)) {
          instructions.AddRange(ParseTagChain(trimmed));
          continue;
        }

        int separatorIndex = trimmed.IndexOf('=');

        if (separatorIndex <= 0) {
          throw new ArgumentException("Invalid display override '" + trimmed + "' (expected 'Field=Value', 'Field=' or 'TAGs+X' / 'TAGs-X' / 'TAGs=X,Y').");
        }

        string fieldName = trimmed.Substring(0, separatorIndex).Trim();

        if (RoutingCondition.IsTagFieldName(fieldName)) {
          throw new ArgumentException("Tags are overridden with the collection form 'TAGs' ('TAGs+X', 'TAGs-X', 'TAGs=X,Y') - not with '" + trimmed + "'.");
        }

        string value = trimmed.Substring(separatorIndex + 1).Trim();
        instructions.Add(new DisplayOverrideInstruction(fieldName, DisplayOverrideOperation.SetScalar, new string[] { value }));
      }

      return new DisplayOverride(instructions.ToArray());
    }

    private static bool StartsWithTagsOperation(string text) {

      if (text.Length <= _TagsFieldName.Length) {
        return false;
      }

      if (!text.StartsWith(_TagsFieldName, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      char operatorChar = text.Substring(_TagsFieldName.Length).TrimStart()[0];

      return operatorChar == '+' || operatorChar == '-' || operatorChar == '=';
    }

    private static DisplayOverrideInstruction[] ParseTagChain(string text) {

      List<DisplayOverrideInstruction> result = new List<DisplayOverrideInstruction>();
      string chain = text.Substring(_TagsFieldName.Length).Trim();

      if (chain.StartsWith("=", StringComparison.Ordinal)) {

        string[] values = chain.Substring(1).Split(',').Select((value) => value.Trim()).Where((value) => value.Length > 0).ToArray();
        result.Add(new DisplayOverrideInstruction(_TagsFieldName, DisplayOverrideOperation.ReplaceTags, values));

        return result.ToArray();
      }

      int position = 0;

      while (position < chain.Length) {

        char operatorChar = chain[position];
        int next = chain.IndexOfAny(new char[] { '+', '-' }, position + 1);

        if (next < 0) {
          next = chain.Length;
        }

        string value = chain.Substring(position + 1, next - position - 1).Trim();

        if (value.Length == 0) {
          throw new ArgumentException("The display override '" + text + "' contains an operation without tag.");
        }

        if (operatorChar == '+') {
          result.Add(new DisplayOverrideInstruction(_TagsFieldName, DisplayOverrideOperation.AddTag, new string[] { value }));
        }
        else {
          result.Add(new DisplayOverrideInstruction(_TagsFieldName, DisplayOverrideOperation.RemoveTag, new string[] { value }));
        }

        position = next;
      }

      return result.ToArray();
    }

    #endregion

    #region " Apply / Capture / Revert "

    /// <summary>
    /// Returns the ORIGINAL values of the overridden fields of the given (source) card - small, so they can be kept
    /// as override snapshot (section 6.5.1).
    /// </summary>
    public JObject CaptureOriginalValues(WorkItem sourceItem) {

      if (sourceItem == null) {
        throw new ArgumentNullException(nameof(sourceItem));
      }

      JObject result = new JObject();

      foreach (string fieldName in this.OverriddenFieldNames) {

        if (string.Equals(fieldName, _TagsFieldName, StringComparison.OrdinalIgnoreCase)) {
          result[_TagsFieldName] = new JArray(RoutingBindingFilter.ReadValues(sourceItem, _TagsFieldName));
          continue;
        }

        object value = sourceItem[fieldName];

        if (value == null) {
          result[fieldName] = JValue.CreateNull();
        }
        else {
          result[fieldName] = JToken.FromObject(value);
        }

      }

      return result;
    }

    /// <summary>
    /// Applies the override to the given card (which must be a COPY - the instance is modified).
    /// </summary>
    public void Apply(WorkItem item) {

      if (item == null) {
        throw new ArgumentNullException(nameof(item));
      }

      if (_Instructions.Any((instruction) => instruction.IsTagInstruction)) {
        item.Tags = this.ComputeDisplayedTags(RoutingBindingFilter.ReadValues(item, _TagsFieldName));
      }

      foreach (DisplayOverrideInstruction instruction in _Instructions) {

        if (!instruction.IsTagInstruction) {

          string value = instruction.Values[0];

          if (value.Length == 0) {
            item[instruction.FieldName] = null;
          }
          else {
            item[instruction.FieldName] = value;
          }

        }

      }

    }

    /// <summary>
    /// Returns the tag set as displayed for the given original tag set.
    /// </summary>
    public string[] ComputeDisplayedTags(string[] originalTags) {

      List<string> tags = new List<string>();

      if (originalTags != null) {
        tags.AddRange(originalTags);
      }

      foreach (DisplayOverrideInstruction instruction in _Instructions) {

        if (instruction.Operation == DisplayOverrideOperation.ReplaceTags) {
          tags = new List<string>(instruction.Values);
        }
        else if (instruction.Operation == DisplayOverrideOperation.AddTag) {

          if (!ContainsIgnoreCase(tags, instruction.Values[0])) {
            tags.Add(instruction.Values[0]);
          }

        }
        else if (instruction.Operation == DisplayOverrideOperation.RemoveTag) {
          tags.RemoveAll((tag) => string.Equals(tag, instruction.Values[0], StringComparison.OrdinalIgnoreCase));
        }

      }

      return tags.ToArray();
    }

    /// <summary>
    /// Returns the overridden scalar fields whose value in the incoming card differs from the displayed (override)
    /// value - such changes are rejected, because scalar overlay fields are read-only (P3).
    /// </summary>
    public string[] GetReadOnlyViolations(WorkItem incoming) {

      List<string> result = new List<string>();

      if (incoming == null) {
        return result.ToArray();
      }

      foreach (DisplayOverrideInstruction instruction in _Instructions) {

        if (instruction.IsTagInstruction) {
          continue;
        }

        string displayed = instruction.Values[0];
        string current = RoutingBindingFilter.ReadValues(incoming, instruction.FieldName).FirstOrDefault();

        if (current == null) {
          current = string.Empty;
        }

        if (!string.Equals(current, displayed, StringComparison.Ordinal) && !result.Contains(instruction.FieldName)) {
          result.Add(instruction.FieldName);
        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Reverse step before every write (P1, P2): restores the overridden fields of the incoming card from the
    /// ORIGINAL source values. Scalar fields get their original value; the tag set is merged by delta (the tags
    /// the user added / removed compared to the DISPLAYED set are applied to the ORIGINAL set), so a tag hidden by
    /// 'TAGs-X' stays in the source.
    /// </summary>
    public void Revert(WorkItem incoming, JObject originalValues) {

      if (incoming == null) {
        throw new ArgumentNullException(nameof(incoming));
      }

      if (originalValues == null) {
        throw new ArgumentNullException(nameof(originalValues));
      }

      foreach (string fieldName in this.OverriddenFieldNames) {

        if (string.Equals(fieldName, _TagsFieldName, StringComparison.OrdinalIgnoreCase)) {
          incoming.Tags = this.MergeTags(RoutingBindingFilter.ReadValues(incoming, _TagsFieldName), ReadOriginalTags(originalValues));
          continue;
        }

        JToken original = GetProperty(originalValues, fieldName);
        incoming[fieldName] = ToClrValue(original);
      }

    }

    /// <summary>
    /// Applies the delta between the displayed tag set and the incoming tag set to the original tag set.
    /// </summary>
    public string[] MergeTags(string[] incomingTags, string[] originalTags) {

      string[] displayed = this.ComputeDisplayedTags(originalTags);
      List<string> result = new List<string>();

      if (originalTags != null) {
        result.AddRange(originalTags);
      }

      if (incomingTags == null) {
        incomingTags = new string[0];
      }

      foreach (string removed in displayed.Where((tag) => !ContainsIgnoreCase(incomingTags, tag))) {
        result.RemoveAll((tag) => string.Equals(tag, removed, StringComparison.OrdinalIgnoreCase));
      }

      foreach (string added in incomingTags.Where((tag) => !ContainsIgnoreCase(displayed, tag))) {

        if (!ContainsIgnoreCase(result, added)) {
          result.Add(added);
        }

      }

      return result.ToArray();
    }

    private static string[] ReadOriginalTags(JObject originalValues) {

      JArray array = GetProperty(originalValues, _TagsFieldName) as JArray;

      if (array == null) {
        return new string[0];
      }

      return array.Select((token) => token.ToString()).ToArray();
    }

    private static JToken GetProperty(JObject values, string fieldName) {

      foreach (JProperty property in values.Properties()) {

        if (string.Equals(property.Name, fieldName, StringComparison.OrdinalIgnoreCase)) {
          return property.Value;
        }

      }

      return null;
    }

    private static object ToClrValue(JToken token) {

      if (token == null || token.Type == JTokenType.Null) {
        return null;
      }

      JValue value = token as JValue;

      if (value != null) {
        return value.Value;
      }

      JArray array = token as JArray;

      if (array != null) {
        return array.Select((element) => element.ToString()).ToArray();
      }

      return token.ToObject<Dictionary<string, object>>();
    }

    private static bool ContainsIgnoreCase(IEnumerable<string> values, string value) {

      return values.Any((candidate) => string.Equals(candidate, value, StringComparison.OrdinalIgnoreCase));

    }

    #endregion

  }

}
